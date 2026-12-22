FROM apify/actor-node:22

COPY --chown=myuser package*.json ./
RUN npm install --include=dev --audit=false

COPY --chown=myuser . ./
RUN npm run build && npm prune --omit=dev && rm -rf ~/.npm

CMD npm run start:prod --silent
