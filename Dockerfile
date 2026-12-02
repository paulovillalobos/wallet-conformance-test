# Dockerfile for wallet-conformance-test CLI
FROM node:22.19.0-alpine@sha256:d2166de198f26e17e5a442f537754dd616ab069c47cc57b889310a717e0abbf9

# Set working directory
WORKDIR /wallet-conformance-test

# Puppeteer (PDF report, headless PID authorization) uses the Alpine Chromium
# package: the Chrome that Puppeteer downloads is a glibc build that does not run
# on Alpine, it would land in /root/.cache while the tool runs as node, and none
# is published for linux/arm64. The apk package exists for both architectures.
# Alpine keeps only the current chromium build of a release branch, so it is not
# pinned; the PDF report and the headless authorization warn when its major
# version differs from the Chrome that this Puppeteer release expects
# (src/logic/chromium-version.ts), and docker-publish.yml renders a PDF in the
# image before publishing it.
# Docker's default seccomp profile blocks Chromium's sandbox, so the PDF report,
# which renders the tool's own HTML, runs it without one inside this image only
# (PUPPETEER_NO_SANDBOX=1, read by src/report/pdf.ts alone). The headless
# authorization loads the target's pages and always keeps the sandbox.
ENV PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    PUPPETEER_NO_SANDBOX=1

COPY package.json pnpm-lock.yaml ./

RUN npm install -g pnpm@10.23.0 \
    && apk add --no-cache su-exec chromium ttf-freefont \
    && pnpm install --frozen-lockfile \
    && pnpm rebuild

COPY . .

# bin/wct imports dist/cli.js, which is git-ignored and must be built here.
RUN pnpm build

# Make CLI executable
RUN chmod +x ./bin/wct \
    && chmod +x ./docker-entrypoint.sh \
    && mkdir -p ./data \
    && chown -R node:node /wallet-conformance-test

# The entrypoint prepares bind mounts as root, then drops to the non-root node
# user before starting the application.
ENTRYPOINT ["./docker-entrypoint.sh"]
