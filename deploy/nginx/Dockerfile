# Build from the repository root:  docker build -f deploy/nginx/Dockerfile .
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --include-workspace-root
COPY apps/web apps/web
RUN npm run build -w apps/web

FROM nginx:1.27-alpine
RUN rm -f /etc/nginx/conf.d/default.conf
COPY deploy/nginx/nginx.conf /etc/nginx/nginx.conf
COPY deploy/nginx/site-http.conf.template deploy/nginx/site-https.conf.template deploy/nginx/common.conf deploy/nginx/proxy.conf deploy/nginx/proxy-base.conf deploy/nginx/headers.conf.template /etc/nginx/lms/
COPY deploy/nginx/40-select-site.sh /docker-entrypoint.d/40-select-site.sh
RUN chmod +x /docker-entrypoint.d/40-select-site.sh
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 80 443
HEALTHCHECK --interval=15s --timeout=5s --retries=5 CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1
