FROM node:22-alpine
WORKDIR /app/deploy/payment/internal-service
COPY --chown=node:node deploy/payment/internal-service/package*.json ./
RUN npm ci --omit=dev
COPY --chown=node:node deploy/payment/internal-service/server.js deploy/payment/internal-service/runtime-secrets.js \
     deploy/payment/internal-service/runtime-database.js ./
COPY --chown=node:node omo-mqtt-bridge/paymentGateway.js omo-mqtt-bridge/paymentService.js \
     omo-mqtt-bridge/wechatPayProvider.js omo-mqtt-bridge/paymentIdentity.js \
     omo-mqtt-bridge/paymentIdentityPreparation.js \
     omo-mqtt-bridge/cloudbaseIdentity.js omo-mqtt-bridge/paymentAcceptance.js \
     omo-mqtt-bridge/billingEvidence.js omo-mqtt-bridge/tripPricing.js \
     omo-mqtt-bridge/transactionDb.js /app/omo-mqtt-bridge/
USER node
EXPOSE 3000
CMD ["node", "server.js"]
