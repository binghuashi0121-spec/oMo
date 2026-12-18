# Template. Supply a reviewed, digest-pinned official Node image at build time.
ARG NODE_IMAGE
FROM ${NODE_IMAGE}
WORKDIR /opt/probe
COPY --chown=0:0 --chmod=0444 health.cjs ./health.cjs
USER 1000:1000
ENTRYPOINT ["node", "/opt/probe/health.cjs", "--container"]
