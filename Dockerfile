# ============================================
# Dockerfile - Backend Alo Ganagas
# Node.js + Express + Prisma + PostgreSQL
# ============================================

FROM node:22-alpine AS base

# Instalar OpenSSL para Prisma
RUN apk add --no-cache openssl

WORKDIR /app

# --- Etapa de dependencias ---
FROM base AS deps

COPY package.json package-lock.json* ./
COPY prisma ./prisma/

RUN npm ci --omit=dev && npx prisma generate

# --- Etapa de produccion ---
FROM base AS production

WORKDIR /app

# Copiar dependencias instaladas
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/prisma ./prisma

# Copiar codigo fuente
COPY . .

# Archivos se almacenan en Wasabi S3 (no se necesita directorio local)
# Variables requeridas en runtime: S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_BUCKET, S3_REGION, S3_ENDPOINT

# Usuario no-root por seguridad
RUN addgroup -g 1001 -S appgroup && \
    adduser -S appuser -u 1001 -G appgroup && \
    chown -R appuser:appgroup /app

USER appuser

EXPOSE 4024

# Health check
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:4024/api/ping || exit 1

# Script de inicio: migrar y arrancar
CMD ["sh", "-c", "npx prisma migrate deploy && node index.js"]
