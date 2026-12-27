FROM node:22-alpine AS build
WORKDIR /workspace
COPY . .
RUN npm ci
ARG VITE_API_BASE_URL=http://localhost:3001/api/v1
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL
ARG VITE_SEAT_AVAILABILITY_WS_ENABLED=false
ENV VITE_SEAT_AVAILABILITY_WS_ENABLED=$VITE_SEAT_AVAILABILITY_WS_ENABLED
ARG VITE_WS_BASE_URL=
ENV VITE_WS_BASE_URL=$VITE_WS_BASE_URL
RUN npm run build -w @cinebook/web

FROM nginx:1.27-alpine
COPY infra/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
EXPOSE 80
