ARG MAGPIE_IMAGE=ghcr.io/yetone/magpie:latest
FROM ${MAGPIE_IMAGE}
USER root
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium chromium-sandbox fonts-noto-cjk novnc websockify \
    tigervnc-standalone-server tigervnc-tools xauth util-linux \
    && rm -rf /var/lib/apt/lists/*
COPY --chmod=755 start.sh /usr/local/bin/gemini-desktop
USER nonroot
ENV GEMINI_WEB_BROWSER=/usr/bin/chromium \
    GEMINI_WEB_DESKTOP_URL="http://127.0.0.1:6080/vnc.html?autoconnect=true&resize=scale&reconnect=true&compression=1"
ENTRYPOINT ["/usr/local/bin/gemini-desktop", "/usr/share/novnc"]
CMD ["/magpie", "web", "--addr", "0.0.0.0:3430", "--no-open"]
