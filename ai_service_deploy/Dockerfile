FROM python:3.13-slim

WORKDIR /app

# System dependencies for soundfile / librosa audio decoding and Thai fonts for PDF
RUN apt-get update && apt-get install -y --no-install-recommends \
    libsndfile1 \
    ffmpeg \
    fonts-thai-tlwg \
    fonts-noto-core \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

ENV NUMBA_CACHE_DIR=/tmp/numba_cache
ENV PORT=8000

EXPOSE 8000

CMD ["sh", "-c", "uvicorn app:app --host 0.0.0.0 --port ${PORT:-8000}"]
