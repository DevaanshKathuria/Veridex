FROM node:20-alpine

WORKDIR /app

RUN apk add --no-cache curl

COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY api/package*.json ./api/
COPY worker/package*.json ./worker/

RUN npm ci --workspace=@veridex/shared --workspace=api

COPY packages/shared ./packages/shared
COPY api ./api

RUN npm run build --workspace=@veridex/shared && npm run build --workspace=api

CMD ["node", "api/dist/index.js"]
