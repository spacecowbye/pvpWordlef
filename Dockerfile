# pvpWordle app image. node:22-alpine is multi-arch, so this builds natively on a
# Raspberry Pi (arm64) as well as on x86 machines.
FROM node:22-alpine

WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000

# Install production dependencies first so this layer is cached between code changes
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY public ./public

USER node
EXPOSE 3000

# The home page is static, so a 200 on / means Express is up
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:3000/ || exit 1

CMD ["node", "src/index.js"]
