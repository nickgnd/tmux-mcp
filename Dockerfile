# Build stage: compile TypeScript with dev dependencies available.
FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Runtime stage: tmux plus production dependencies only.
FROM node:22-alpine

# tmux is the whole point of this server; without it every tool call fails.
RUN apk add --no-cache tmux

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/build ./build

# The server drives tmux as whoever runs it, so don't run it as root.
USER node

# The MCP server speaks JSON-RPC over stdio, so it must be run with `-i`
# and must never write anything but protocol messages to stdout.
ENTRYPOINT ["node", "build/index.js"]
