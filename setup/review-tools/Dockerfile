FROM docker:29.9.2-cli AS docker
FROM oven/bun:1.4.5 AS bun
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates git fonts-dejavu-core fontconfig procps \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=docker /usr/local/bin/docker /usr/bin/docker
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
ENV PLAYWRIGHT_CORE_PATH=/opt/kantei/node_modules/playwright-core/index.js
RUN mkdir /opt/kantei && cd /opt/kantei \
    && bun add --ignore-scripts --no-cache playwright-core@1.66.1 @anthropic-ai/claude-code@2.1.358 \
    && ln -s /opt/kantei/node_modules/@anthropic-ai/claude-code-linux-*/claude /usr/local/bin/claude \
    && claude --version \
    && bun node_modules/playwright-core/cli.js install --with-deps --no-shell chromium \
    && apt-get clean && rm -rf /var/lib/apt/lists/*
COPY bin/ /usr/local/bin/
