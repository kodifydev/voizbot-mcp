FROM node:22-alpine
LABEL io.modelcontextprotocol.server.name="io.github.kodifydev/voizbot-mcp"
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY dist ./dist
ENTRYPOINT ["node", "dist/index.js"]
