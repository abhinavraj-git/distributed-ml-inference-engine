FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/app/.cache/huggingface

WORKDIR /app

# Dependencies first. requirements.txt carries the PyTorch CPU index.
# psycopg[binary] bundles its own libpq, so no apt packages are needed.
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Bake the model in at build time, through the same load() the worker uses.
COPY model.py .
ARG MODEL_NAME=distilbert/distilbert-base-uncased-finetuned-sst-2-english
ENV MODEL_NAME=${MODEL_NAME}
RUN python -c "import model; model.load()"

# From here on, read only the baked cache: the image runs with --net=none.
ENV HF_HUB_OFFLINE=1

COPY db.py worker.py ./

CMD ["python", "worker.py"]
