FROM node:20-alpine
WORKDIR /app
COPY package.json .
RUN npm install --production --no-audit --no-fund
COPY server.js .
ENV PORT=8080
EXPOSE 8080
# Fast, cheap healthcheck for quick readiness
HEALTHCHECK --interval=2s --timeout=2s --start-period=2s --retries=3 \
  CMD wget -qO- http://localhost:8080/health || exit 1
CMD ["node", "server.js"]
