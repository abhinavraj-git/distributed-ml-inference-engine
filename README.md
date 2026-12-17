# Inference Engine

An asynchronous sentiment-inference service: clients submit text to an Express API, which records each job in PostgreSQL and publishes it to RabbitMQ; Python workers consume the queue, run a DistilBERT sentiment model on CPU, and write results back to PostgreSQL, while Redis handles rate limiting and clients poll the API for job status and results.

## Rollback

To redeploy a previous commit, run this on the VM, replacing `<previous-sha>` with that commit's full SHA:

```sh
cd ~/app && export TAG=<previous-sha> && docker compose --env-file .env -f docker-compose.prod.yml pull && docker compose --env-file .env -f docker-compose.prod.yml up -d --scale worker=1
```

Re-running that commit's Deploy run from the Actions tab does the same.
