/*
 * doedesk-forwarder: runs inside the Linux sandbox in place of `node -e SANDBOX_FORWARDER`
 * (packages/privacy-gateway/src/copy/sandboxForwarder.ts), so the sandbox needs no Node.js.
 *
 *   doedesk-forwarder [--in PORT:SOCKET]... [--out SOCKET:PORT]...
 *                     [--unset NAME]... [--set NAME=VALUE]... -- PROGRAM [ARGUMENTS]
 *
 * --in listens on 127.0.0.1:PORT and carries each connection to the Unix SOCKET; --out listens
 * on SOCKET and carries each connection to 127.0.0.1:PORT. --unset and --set change the
 * environment of PROGRAM alone, in order. Every listener is up before PROGRAM starts.
 * Exits with PROGRAM's code (128 + signal when a signal ended it), 126 when a listener cannot
 * start, 127 when PROGRAM cannot run, 2 on a usage error.
 */
#define _POSIX_C_SOURCE 200809L
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

#define VERSION "1"
#define BUFFER_SIZE 65536

enum { TO_UNIX, TO_TCP };

struct listener {
  int fd;
  int target;
  int port;
  const char *socket;
  const char *name;
};

struct direction {
  char buffer[BUFFER_SIZE];
  size_t length;
  size_t offset;
  int ended;
  int shut;
};

/* fd[0] is the accepted side, fd[1] the side connected to; way[i] carries fd[i] to fd[1 - i]. */
struct connection {
  int fd[2];
  struct direction way[2];
  struct connection *next;
};

static volatile sig_atomic_t child = 0;
static int wake[2] = {-1, -1};

static void fail(int code, const char *what, const char *detail) {
  fprintf(stderr, "doedesk-forwarder: %s %s: %s\n", what, detail, strerror(errno));
  exit(code);
}

static void usage(void) {
  fputs("usage: doedesk-forwarder [--in PORT:SOCKET]... [--out SOCKET:PORT]... [--unset NAME]... "
        "[--set NAME=VALUE]... -- PROGRAM [ARGUMENTS]\n",
        stderr);
  exit(2);
}

static void own(int fd, int nonblocking) {
  fcntl(fd, F_SETFD, FD_CLOEXEC);
  if (nonblocking) fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
}

static int parse_port(const char *text) {
  char *end;
  long port;
  errno = 0;
  port = strtol(text, &end, 10);
  if (errno != 0 || end == text || *end != '\0' || port < 0 || port > 65535) usage();
  return (int)port;
}

static void unix_address(struct sockaddr_un *address, const char *path) {
  memset(address, 0, sizeof *address);
  address->sun_family = AF_UNIX;
  if (strlen(path) >= sizeof address->sun_path) {
    errno = ENAMETOOLONG;
    fail(126, "socket", path);
  }
  strcpy(address->sun_path, path);
}

static void tcp_address(struct sockaddr_in *address, int port) {
  memset(address, 0, sizeof *address);
  address->sin_family = AF_INET;
  address->sin_port = htons((unsigned short)port);
  inet_pton(AF_INET, "127.0.0.1", &address->sin_addr);
}

static void start_listener(struct listener *listener) {
  int one = 1;
  if (listener->target == TO_UNIX) {
    struct sockaddr_in address;
    tcp_address(&address, listener->port);
    listener->fd = socket(AF_INET, SOCK_STREAM, 0);
    if (listener->fd < 0) fail(126, "socket", "tcp");
    setsockopt(listener->fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
    if (bind(listener->fd, (struct sockaddr *)&address, sizeof address) != 0)
      fail(126, "listen on 127.0.0.1 port", listener->name);
  } else {
    struct sockaddr_un address;
    unix_address(&address, listener->socket);
    listener->fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (listener->fd < 0) fail(126, "socket", "unix");
    unlink(listener->socket);
    if (bind(listener->fd, (struct sockaddr *)&address, sizeof address) != 0)
      fail(126, "listen on", listener->socket);
  }
  if (listen(listener->fd, SOMAXCONN) != 0) fail(126, "listen on", listener->name);
  own(listener->fd, 1);
}

static int connect_target(const struct listener *listener) {
  int fd;
  if (listener->target == TO_UNIX) {
    struct sockaddr_un address;
    unix_address(&address, listener->socket);
    fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd >= 0 && connect(fd, (struct sockaddr *)&address, sizeof address) == 0) return fd;
  } else {
    struct sockaddr_in address;
    tcp_address(&address, listener->port);
    fd = socket(AF_INET, SOCK_STREAM, 0);
    if (fd >= 0 && connect(fd, (struct sockaddr *)&address, sizeof address) == 0) return fd;
  }
  if (fd >= 0) close(fd);
  return -1;
}

static void on_signal(int signal_number) {
  if (child > 0) kill((pid_t)child, signal_number);
}

static void on_child(int signal_number) {
  int saved = errno;
  ssize_t ignored = write(wake[1], "", 1);
  (void)signal_number;
  (void)ignored;
  errno = saved;
}

static void handle(int signal_number, void (*handler)(int)) {
  struct sigaction action;
  memset(&action, 0, sizeof action);
  action.sa_handler = handler;
  action.sa_flags = SA_RESTART;
  sigemptyset(&action.sa_mask);
  sigaction(signal_number, &action, NULL);
}

/* Moves what one side sent to the other; returns 0 when the connection is done. */
static int carry(struct connection *connection, int from, int readable) {
  struct direction *way = &connection->way[from];
  int to = connection->fd[1 - from];
  if (readable && way->length == 0 && !way->ended) {
    ssize_t got = read(connection->fd[from], way->buffer, sizeof way->buffer);
    if (got > 0) {
      way->length = (size_t)got;
      way->offset = 0;
    } else if (got == 0) {
      way->ended = 1;
    } else if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR) {
      return 0;
    }
  }
  while (way->offset < way->length) {
    ssize_t sent = write(to, way->buffer + way->offset, way->length - way->offset);
    if (sent < 0) {
      if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) break;
      return 0;
    }
    way->offset += (size_t)sent;
  }
  if (way->offset == way->length) way->length = way->offset = 0;
  if (way->ended && way->length == 0 && !way->shut) {
    shutdown(to, SHUT_WR);
    way->shut = 1;
  }
  return !(connection->way[0].shut && connection->way[1].shut);
}

static short wanted(const struct connection *connection, int side) {
  short events = 0;
  if (connection->way[side].length == 0 && !connection->way[side].ended) events |= POLLIN;
  if (connection->way[1 - side].length > 0) events |= POLLOUT;
  return events;
}

static void accept_all(const struct listener *listener, struct connection **connections) {
  for (;;) {
    struct connection *connection;
    int inside = accept(listener->fd, NULL, NULL);
    int outside;
    if (inside < 0) return;
    outside = connect_target(listener);
    if (outside < 0 || (connection = calloc(1, sizeof *connection)) == NULL) {
      close(inside);
      if (outside >= 0) close(outside);
      continue;
    }
    own(inside, 1);
    own(outside, 1);
    connection->fd[0] = inside;
    connection->fd[1] = outside;
    connection->next = *connections;
    *connections = connection;
  }
}

static void change_environment(char **argv, const int *changes, size_t count) {
  size_t i;
  for (i = 0; i < count; i++) {
    char *value = argv[changes[i] + 1];
    if (strcmp(argv[changes[i]], "--unset") == 0) {
      unsetenv(value);
    } else {
      char *equals = strchr(value, '=');
      *equals = '\0';
      setenv(value, equals + 1, 1);
    }
  }
}

static void exec_program(char **argv, int first, const int *changes, size_t count) {
  signal(SIGPIPE, SIG_DFL);
  signal(SIGCHLD, SIG_DFL);
  change_environment(argv, changes, count);
  execvp(argv[first], &argv[first]);
  fprintf(stderr, "doedesk-forwarder: %s: %s\n", argv[first], strerror(errno));
  _exit(127);
}

int main(int argc, char **argv) {
  struct listener *listeners = calloc((size_t)argc, sizeof *listeners);
  int *changes = calloc((size_t)argc, sizeof *changes);
  struct connection *connections = NULL;
  struct pollfd *polled = NULL;
  size_t listener_count = 0, change_count = 0, capacity = 0, i;
  int first = 1;
  pid_t pid;

  if (listeners == NULL || changes == NULL) return 126;
  for (; first < argc; first++) {
    const char *flag = argv[first];
    if (strcmp(flag, "--") == 0) {
      first++;
      break;
    }
    if (strcmp(flag, "--version") == 0) {
      puts("doedesk-forwarder " VERSION);
      return 0;
    }
    if (first + 1 >= argc) usage();
    if (strcmp(flag, "--in") == 0 || strcmp(flag, "--out") == 0) {
      char *value = argv[++first];
      char *colon = strchr(value, ':');
      struct listener *listener = &listeners[listener_count++];
      if (colon == NULL || colon == value || colon[1] == '\0') usage();
      *colon = '\0';
      listener->target = strcmp(flag, "--in") == 0 ? TO_UNIX : TO_TCP;
      listener->port = parse_port(listener->target == TO_UNIX ? value : colon + 1);
      listener->socket = listener->target == TO_UNIX ? colon + 1 : value;
      listener->name = value;
    } else if (strcmp(flag, "--unset") == 0 || strcmp(flag, "--set") == 0) {
      const char *value = argv[first + 1];
      if (value[0] == '\0' || value[0] == '=') usage();
      if (strcmp(flag, "--set") == 0 && strchr(value, '=') == NULL) usage();
      if (strcmp(flag, "--unset") == 0 && strchr(value, '=') != NULL) usage();
      changes[change_count++] = first++;
    } else {
      usage();
    }
  }
  if (first >= argc) usage();

  for (i = 0; i < listener_count; i++) start_listener(&listeners[i]);
  if (pipe(wake) != 0) fail(126, "pipe", "");
  own(wake[0], 1);
  own(wake[1], 1);
  handle(SIGCHLD, on_child);
  handle(SIGPIPE, SIG_IGN);

  pid = fork();
  if (pid < 0) fail(126, "fork", argv[first]);
  if (pid == 0) exec_program(argv, first, changes, change_count);
  child = pid;
  handle(SIGTERM, on_signal);
  handle(SIGINT, on_signal);
  handle(SIGHUP, on_signal);

  for (;;) {
    size_t count = 1 + listener_count, slot;
    struct connection *connection, **link;
    int status;
    if (waitpid(pid, &status, WNOHANG) == pid) {
      if (WIFEXITED(status)) return WEXITSTATUS(status);
      return 128 + (WIFSIGNALED(status) ? WTERMSIG(status) : 0);
    }
    for (connection = connections; connection != NULL; connection = connection->next) count += 2;
    if (count > capacity) {
      struct pollfd *grown = realloc(polled, count * 2 * sizeof *polled);
      if (grown == NULL) fail(1, "memory", "");
      polled = grown;
      capacity = count * 2;
    }
    memset(polled, 0, count * sizeof *polled);
    polled[0].fd = wake[0];
    polled[0].events = POLLIN;
    for (i = 0; i < listener_count; i++) {
      polled[1 + i].fd = listeners[i].fd;
      polled[1 + i].events = POLLIN;
    }
    slot = 1 + listener_count;
    for (connection = connections; connection != NULL; connection = connection->next) {
      int side;
      for (side = 0; side < 2; side++, slot++) {
        polled[slot].events = wanted(connection, side);
        /* A side with nothing wanted is left out, or a hung-up peer would wake poll forever. */
        polled[slot].fd = polled[slot].events != 0 ? connection->fd[side] : -1;
      }
    }
    if (poll(polled, (nfds_t)count, -1) < 0) continue;
    if (polled[0].revents != 0) {
      char drain[64];
      while (read(wake[0], drain, sizeof drain) > 0) {
      }
    }
    slot = 1 + listener_count;
    for (link = &connections; (connection = *link) != NULL; slot += 2) {
      if (carry(connection, 0, polled[slot].revents != 0) &&
          carry(connection, 1, polled[slot + 1].revents != 0)) {
        link = &connection->next;
      } else {
        close(connection->fd[0]);
        close(connection->fd[1]);
        *link = connection->next;
        free(connection);
      }
    }
    for (i = 0; i < listener_count; i++) {
      if (polled[1 + i].revents & POLLIN) accept_all(&listeners[i], &connections);
    }
  }
}
