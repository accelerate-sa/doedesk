//! The app's MCP server, answered for over a byte stream. Inside the container the program speaks
//! MCP's standard-input form (one JSON-RPC message a line) to a small relay; out here each
//! message becomes a request to the app's own server on this computer, which the container
//! cannot call, and the server's key is added here, so it never enters the container.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};

#[derive(Clone)]
pub struct Server {
    pub port: u16,
    pub path: String,
    pub headers: Vec<(String, String)>,
}

/// What the server told this session to send back with every later request.
#[derive(Default)]
struct Session {
    id: Option<String>,
    protocol: Option<String>,
}

struct Response {
    status: u16,
    headers: Vec<(String, String)>,
    body: Box<dyn Read>,
}

impl Response {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

/// A body sent in chunks, each led by its length in hexadecimal.
struct Chunked<R: BufRead> {
    inner: R,
    left: usize,
    done: bool,
}

impl<R: BufRead> Read for Chunked<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if self.done {
            return Ok(0);
        }
        if self.left == 0 {
            let mut line = String::new();
            self.inner.read_line(&mut line)?;
            if line.trim().is_empty() {
                // The line that ends the chunk before.
                line.clear();
                self.inner.read_line(&mut line)?;
            }
            let length = line.trim().split(';').next().unwrap_or("");
            self.left = usize::from_str_radix(length, 16).map_err(|_| {
                std::io::Error::new(std::io::ErrorKind::InvalidData, "chunk length")
            })?;
            if self.left == 0 {
                self.done = true;
                return Ok(0);
            }
        }
        let take = buffer.len().min(self.left);
        let read = self.inner.read(&mut buffer[..take])?;
        if read == 0 {
            self.done = true;
        }
        self.left -= read;
        Ok(read)
    }
}

fn post(server: &Server, session: &Mutex<Session>, body: &str) -> std::io::Result<Response> {
    let mut stream = TcpStream::connect(("127.0.0.1", server.port))?;
    // A tool call may run for minutes; a server that never answers is given up on.
    stream.set_read_timeout(Some(Duration::from_secs(30 * 60)))?;
    let mut request = format!(
        "POST {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nConnection: close\r\nContent-Length: {}\r\n",
        server.path,
        server.port,
        body.len()
    );
    for (name, value) in &server.headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    {
        let session = session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(id) = &session.id {
            request.push_str(&format!("Mcp-Session-Id: {id}\r\n"));
        }
        if let Some(protocol) = &session.protocol {
            request.push_str(&format!("MCP-Protocol-Version: {protocol}\r\n"));
        }
    }
    request.push_str("\r\n");
    stream.write_all(request.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()?;

    let mut reader = BufReader::new(stream);
    let mut status_line = String::new();
    reader.read_line(&mut status_line)?;
    let status = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "status line"))?;
    let mut headers = Vec::new();
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 || line.trim().is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_owned(), value.trim().to_owned()));
        }
    }
    let header = |name: &str| {
        headers
            .iter()
            .find(|(key, _): &&(String, String)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.clone())
    };
    let chunked =
        header("transfer-encoding").is_some_and(|value| value.to_lowercase().contains("chunked"));
    let length = header("content-length").and_then(|value| value.parse::<u64>().ok());
    let body: Box<dyn Read> = if chunked {
        Box::new(Chunked {
            inner: reader,
            left: 0,
            done: false,
        })
    } else if let Some(length) = length {
        Box::new(reader.take(length))
    } else {
        Box::new(reader)
    };
    Ok(Response {
        status,
        headers,
        body,
    })
}

/// One line for the program: a JSON-RPC message never holds a raw line break.
fn deliver(out: &Mutex<Box<dyn Write + Send>>, message: &str) {
    let line: String = message
        .chars()
        .filter(|character| *character != '\n' && *character != '\r')
        .collect();
    if line.trim().is_empty() {
        return;
    }
    let mut out = out.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let _ = out.write_all(line.as_bytes());
    let _ = out.write_all(b"\n");
    let _ = out.flush();
}

fn failure(id: &Value, message: &str) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } })
        .to_string()
}

/// Sends one message of the program's to the server and hands back whatever it answers.
fn exchange(
    server: &Server,
    session: &Mutex<Session>,
    out: &Mutex<Box<dyn Write + Send>>,
    line: &str,
) {
    let parsed: Option<Value> = serde_json::from_str(line).ok();
    // Only a request waits for an answer; a notification that fails is dropped.
    let id = parsed
        .as_ref()
        .and_then(|message| message.get("id").cloned())
        .filter(|_| {
            parsed
                .as_ref()
                .is_some_and(|message| message.get("method").is_some())
        });
    let initialize = parsed
        .as_ref()
        .and_then(|message| message.get("method"))
        .and_then(Value::as_str)
        == Some("initialize");
    let mut response = match post(server, session, line) {
        Ok(response) => response,
        Err(cause) => {
            if let Some(id) = &id {
                deliver(
                    out,
                    &failure(
                        id,
                        &format!("DoeDesk's tools could not be reached: {cause}"),
                    ),
                );
            }
            return;
        }
    };
    if let Some(given) = response.header("mcp-session-id") {
        session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .id = Some(given.to_owned());
    }
    if !(200..300).contains(&response.status) {
        if let Some(id) = &id {
            deliver(
                out,
                &failure(
                    id,
                    &format!("DoeDesk's tools answered with status {}", response.status),
                ),
            );
        }
        return;
    }
    let note_protocol = |text: &str| {
        if !initialize {
            return;
        }
        let version = serde_json::from_str::<Value>(text)
            .ok()
            .and_then(|message| {
                message
                    .pointer("/result/protocolVersion")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            });
        if let Some(version) = version {
            session
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .protocol = Some(version);
        }
    };
    let events = response
        .header("content-type")
        .is_some_and(|kind| kind.to_lowercase().starts_with("text/event-stream"));
    if !events {
        let mut text = String::new();
        if response.body.read_to_string(&mut text).is_ok() {
            note_protocol(&text);
            deliver(out, &text);
        }
        return;
    }
    // Server-sent events: the `data:` lines of one event are one message.
    let mut data = String::new();
    for line in BufReader::new(response.body).lines() {
        let Ok(line) = line else { break };
        if line.is_empty() {
            if !data.is_empty() {
                note_protocol(&data);
                deliver(out, &data);
                data.clear();
            }
        } else if let Some(rest) = line.strip_prefix("data:") {
            data.push_str(rest.strip_prefix(' ').unwrap_or(rest));
        }
    }
    if !data.is_empty() {
        note_protocol(&data);
        deliver(out, &data);
    }
}

/// Serves one program until it closes its side. Each message is answered on a thread of its
/// own, since a tool call that runs long must not hold up the next one.
pub fn bridge(input: impl Read, output: Box<dyn Write + Send>, server: Server) {
    let session = Arc::new(Mutex::new(Session::default()));
    let out = Arc::new(Mutex::new(output));
    let mut pending = Vec::new();
    for line in BufReader::new(input).lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let first = session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .id
            .is_none();
        let (server, session, out) = (server.clone(), Arc::clone(&session), Arc::clone(&out));
        if first {
            // Until the session has its id, messages go one at a time: the next needs it.
            exchange(&server, &session, &out, &line);
        } else {
            pending.push(std::thread::spawn(move || {
                exchange(&server, &session, &out, &line)
            }));
        }
    }
    for thread in pending {
        let _ = thread.join();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::mpsc;

    /// A server that answers each request with the next canned response and reports what it got.
    fn serve(responses: Vec<String>) -> (u16, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let (seen, requests) = mpsc::channel();
        std::thread::spawn(move || {
            for response in responses {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut head = String::new();
                let mut length = 0;
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                        length = value.trim().parse().unwrap();
                    }
                    if line == "\r\n" {
                        break;
                    }
                    head.push_str(&line);
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                seen.send(format!("{head}\n{}", String::from_utf8(body).unwrap()))
                    .unwrap();
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        (port, requests)
    }

    struct Collected(Arc<Mutex<Vec<u8>>>);
    impl Write for Collected {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    fn run(input: &str, responses: Vec<String>) -> (Vec<String>, Vec<String>) {
        let (port, requests) = serve(responses);
        let collected = Arc::new(Mutex::new(Vec::new()));
        let server = Server {
            port,
            path: "/mcp".into(),
            headers: vec![("Authorization".into(), "Bearer key-of-the-app".into())],
        };
        bridge(
            input.as_bytes(),
            Box::new(Collected(Arc::clone(&collected))),
            server,
        );
        let output = String::from_utf8(collected.lock().unwrap().clone()).unwrap();
        (
            output.lines().map(str::to_owned).collect(),
            requests.try_iter().collect(),
        )
    }

    fn initialized() -> String {
        let body = "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2025-06-18\"}}";
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nMcp-Session-Id: s-1\r\nContent-Length: {}\r\n\r\n{body}",
            body.len()
        )
    }

    fn in_chunks(head: &str, parts: &[&str]) -> String {
        let mut response = format!("{head}Transfer-Encoding: chunked\r\n\r\n");
        for part in parts {
            response.push_str(&format!("{:x}\r\n{part}\r\n", part.len()));
        }
        response.push_str("0\r\n\r\n");
        response
    }

    #[test]
    fn adds_the_apps_key_and_carries_the_session_to_later_requests() {
        let input = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\"}\n{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}\n";
        let (lines, requests) = run(
            input,
            vec![
                initialized(),
                "HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\n\r\n".into(),
            ],
        );
        assert_eq!(
            lines,
            ["{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":\"2025-06-18\"}}"]
        );
        assert!(requests[0].contains("POST /mcp HTTP/1.1"));
        assert!(requests[0].contains("Authorization: Bearer key-of-the-app"));
        assert!(!requests[0].contains("Mcp-Session-Id"));
        assert!(requests[1].contains("Mcp-Session-Id: s-1"));
        assert!(requests[1].contains("MCP-Protocol-Version: 2025-06-18"));
        assert!(
            requests[1].ends_with("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}")
        );
    }

    #[test]
    fn reads_an_answer_sent_as_events_in_chunks() {
        let events = in_chunks(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n",
            &[
                "event: message\ndata: {\"jsonrpc\":\"2.0\",",
                "\"method\":\"notifications/progress\"}\n\n",
                "data: {\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"a\":1}}\n\n",
            ],
        );
        let input = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\"}\n{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\"}\n";
        let (lines, _) = run(input, vec![initialized(), events]);
        assert_eq!(
            lines[1..],
            [
                "{\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\"}",
                "{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{\"a\":1}}"
            ]
        );
    }

    #[test]
    fn answers_a_request_the_server_refused_and_drops_a_refused_notification() {
        let refused = || "HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\n\r\n".to_owned();
        let input = "{\"jsonrpc\":\"2.0\",\"id\":7,\"method\":\"tools/list\"}\n{\"jsonrpc\":\"2.0\",\"method\":\"notifications/cancelled\"}\n";
        let (lines, _) = run(input, vec![refused(), refused()]);
        assert_eq!(lines.len(), 1);
        let answer: Value = serde_json::from_str(&lines[0]).unwrap();
        assert_eq!(answer["id"], 7);
        assert!(answer["error"]["message"].as_str().unwrap().contains("401"));
    }

    #[test]
    fn answers_when_the_server_is_not_there() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        drop(listener);
        let collected = Arc::new(Mutex::new(Vec::new()));
        let server = Server {
            port,
            path: "/mcp".into(),
            headers: vec![],
        };
        bridge(
            "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/list\"}\n".as_bytes(),
            Box::new(Collected(Arc::clone(&collected))),
            server,
        );
        let output = String::from_utf8(collected.lock().unwrap().clone()).unwrap();
        let answer: Value = serde_json::from_str(output.trim()).unwrap();
        assert_eq!(answer["id"], 3);
        assert!(
            answer["error"]["message"]
                .as_str()
                .unwrap()
                .contains("could not be reached")
        );
    }
}
