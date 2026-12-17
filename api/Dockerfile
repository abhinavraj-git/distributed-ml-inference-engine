FROM node:24-slim

# Prisma's schema engine needs OpenSSL, which Debian slim images don't ship.
# Install it before npm ci so Prisma picks the matching engine.
RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Dependency files first, so code changes don't invalidate the install layer.
COPY package.json package-lock.json prisma.config.js ./
COPY prisma ./prisma

# No --omit=dev: the prisma CLI (a devDependency) runs migrations at start.
RUN npm ci

# prisma.config.js reads DATABASE_URL even for generate. The placeholder is set
# for this one command only and is never stored in the image; generate never connects.
RUN DATABASE_URL="postgresql://placeholder:placeholder@localhost:5432/placeholder" npx prisma generate

COPY src ./src

ENV NODE_ENV=production
EXPOSE 3000

CMD ["sh", "-c", "npx --no-install prisma migrate deploy && exec node src/server.js"]
