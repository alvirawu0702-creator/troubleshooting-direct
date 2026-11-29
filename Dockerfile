FROM node:22-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --include=optional --no-fund --no-audit \
    && node --input-type=module -e "import sharp from 'sharp'; await sharp({create:{width:1,height:1,channels:3,background:'#fff'}}).png().toBuffer()" \
    && npm cache clean --force

COPY admin/ ./admin/
COPY sql/ ./sql/
COPY src/ ./src/
COPY docker-entrypoint.sh /usr/local/bin/workbench-entrypoint
RUN sed -i 's/\r$//' /usr/local/bin/workbench-entrypoint \
    && chmod 0755 /usr/local/bin/workbench-entrypoint \
    && command -v setpriv

ENTRYPOINT ["/usr/local/bin/workbench-entrypoint"]
CMD ["node", "src/local-admin.ts"]
