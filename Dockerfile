FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY schema.sql ./
COPY src ./src
COPY public ./public
ENV BOARD_HOST=0.0.0.0 BOARD_PORT=8080
EXPOSE 8080
USER node
CMD ["node", "src/server.js"]
