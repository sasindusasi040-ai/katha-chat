FROM python:3.12-slim

# Hugging Face Spaces runs containers as UID 1000 by default
RUN useradd -m -u 1000 user
WORKDIR /app

COPY --chown=user requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=user . .
RUN mkdir -p /app/uploads /app/data && chown -R user:user /app

USER user

ENV PORT=7860
ENV HOST=0.0.0.0
ENV KATHA_DB_PATH=/app/data/katha.db
ENV KATHA_UPLOAD_DIR=/app/uploads

EXPOSE 7860
CMD ["python", "server.py"]
