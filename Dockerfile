# One small image that serves the app and its data. Secrets come from the host's settings, never from here.
FROM node:24-slim AS build
WORKDIR /app
ENV MONGOMS_DISABLE_POSTINSTALL=1 CI=1
COPY . .
RUN npm ci && npm run build:online

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/mobile/package.json apps/mobile/
RUN npm ci --omit=dev --workspace @familyflow/api && npm cache clean --force
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/mobile/dist apps/mobile/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
