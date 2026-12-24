# 阶段 1：构建纯中文大厂风官网与管理后台静态产物
FROM node:24-alpine AS web-builder
WORKDIR /src/web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# 阶段 2：静态编译零 CGO Go 服务端单二进制
FROM golang:1.24-alpine AS server-builder
WORKDIR /src/server
COPY server/go.mod server/go.sum ./
RUN go mod download
COPY server/ ./
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/liuxia-server ./cmd/liuxia-server

# 阶段 3：极简运行时镜像（低配 1C1G 服务器友好）
FROM alpine:3.21
RUN apk add --no-cache ca-certificates tzdata && adduser -D -H -s /sbin/nologin liuxia
WORKDIR /app
COPY --from=server-builder /out/liuxia-server /app/liuxia-server
COPY --from=web-builder /src/web/dist /app/web
RUN mkdir -p /data && chown -R liuxia:liuxia /app /data
USER liuxia

ENV LIUXIA_ADDR=:8080 \
    LIUXIA_DATA_DIR=/data \
    LIUXIA_WEB_DIR=/app/web \
    LIUXIA_TRUST_PROXY=true

VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["/app/liuxia-server"]
