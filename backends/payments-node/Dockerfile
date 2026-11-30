FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
EXPOSE 8080
# Node >= 22.18 запускает .ts напрямую (type stripping), без сборки.
CMD ["node", "src/main.ts"]
