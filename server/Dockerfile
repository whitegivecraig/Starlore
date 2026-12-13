FROM python:3.12-alpine

WORKDIR /app
COPY sync-relay.py /app/sync-relay.py

ENV SYNC_HOST=0.0.0.0 \
    SYNC_PORT=8099 \
    SYNC_DATA_DIR=/data \
    SYNC_PREFIX= \
    SYNC_TTL=604800 \
    SYNC_ROOM_TTL=43200

VOLUME ["/data"]
EXPOSE 8099

CMD ["python3", "/app/sync-relay.py"]
