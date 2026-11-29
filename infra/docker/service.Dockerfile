FROM node:22-alpine
WORKDIR /workspace
COPY . .
RUN npm ci --omit=dev
EXPOSE 3001 3002 3003
