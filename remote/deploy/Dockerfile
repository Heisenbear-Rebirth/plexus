# The image holds one static file and an empty data folder: no shell, no
# package manager, no runtime. Building it on the server only copies files;
# compile the binary beforehand with build.sh.
FROM scratch
ARG TARGETARCH
COPY --chown=65532:65532 out/data /data
COPY --chown=65532:65532 out/run /run/plexus
COPY --chmod=0755 out/plexus-relay-linux-${TARGETARCH} /plexus-relay
USER 65532:65532
ENV PLEXUS_RELAY_DATA=/data
ENTRYPOINT ["/plexus-relay"]
CMD ["serve", "-listen", "unix:/run/plexus/relay.sock", "-trust-proxy"]
