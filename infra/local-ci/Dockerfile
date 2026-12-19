FROM oven/bun:1.4.3-alpine AS bun
FROM debian:bookworm-slim AS guest
RUN apt-get update && apt-get install -y --no-install-recommends linux-image-cloud-amd64 busybox-static cpio \
    && cp /boot/vmlinuz-* /kernel && mkdir -p /rootfs/bin /rootfs/dev /rootfs/sys /rootfs/proc /rootfs/tmp /rootfs/work \
    && cp /bin/busybox /rootfs/bin/
COPY --from=bun /lib/ld-musl-x86_64.so.1 /rootfs/lib/
COPY --from=bun /usr/lib/libstdc++.so.6.* /rootfs/lib/libstdc++.so.6
COPY --from=bun /usr/lib/libgcc_s.so.1 /rootfs/lib/
COPY --from=bun /usr/local/bin/bun /rootfs/bin/bun
COPY --chmod=644 parse.mjs /rootfs/parse.mjs
COPY init /rootfs/init
RUN cd /rootfs && chmod 755 init && find . | cpio -o -H newc > /base

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends qemu-system-x86 cpio \
    && rm -rf /var/lib/apt/lists/*
COPY --from=guest /kernel /base /
COPY --chmod=644 boot /boot-ci
USER 65534:65534
ENTRYPOINT ["/bin/bash", "/boot-ci"]
