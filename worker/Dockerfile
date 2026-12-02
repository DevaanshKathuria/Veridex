FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY api/package*.json ./api/
COPY worker/package*.json ./worker/

RUN npm ci --workspace=@veridex/shared --workspace=worker

COPY packages/shared ./packages/shared
COPY worker ./worker

RUN npm run build --workspace=@veridex/shared && npm run build --workspace=worker

CMD ["node", "worker/dist/index.js"]
