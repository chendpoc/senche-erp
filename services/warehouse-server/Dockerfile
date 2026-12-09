FROM node:24.18.0-alpine
ENV NODE_ENV=production PORT=9000
WORKDIR /srv
COPY --chown=node:node . .
USER node
EXPOSE 9000
CMD ["node", "start.mts"]
