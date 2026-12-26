FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# pdfjs-dist 는 브라우저에 보낼 파일만 쓴다. 서버용 캔버스와 쓰지 않는 파일을 빼면 70MB 쯤 작아진다
RUN npm ci --omit=dev && rm -rf node_modules/@napi-rs && cd node_modules/pdfjs-dist && rm -rf build cmaps iccs image_decoders standard_fonts types web legacy/build/*.map
COPY migrations ./migrations
COPY public ./public
COPY src ./src
RUN mkdir -p /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8090 DATA_DIR=/data
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s CMD wget -q -O /dev/null http://127.0.0.1:8090/healthz || exit 1
CMD ["node", "src/main.ts"]
