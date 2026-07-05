# syntax=docker/dockerfile:1
FROM node:18-alpine AS base
WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm ci --only=production

# Copy source
COPY . .

# App target — used for both app and worker services
FROM base AS app
EXPOSE 3000
CMD ["node", "src/app.js"]
