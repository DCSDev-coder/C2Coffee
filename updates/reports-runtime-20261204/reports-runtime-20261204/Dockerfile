ARG BASE_IMAGE
FROM ${BASE_IMAGE}
COPY --chown=node:node overlay/admin-orders.js /app/dist/http/routes/admin-orders.js
COPY --chown=node:node overlay/admin-menu.js /app/dist/http/routes/admin-menu.js
RUN node --check /app/dist/http/routes/admin-orders.js && node --check /app/dist/http/routes/admin-menu.js
