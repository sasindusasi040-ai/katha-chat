FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
RUN mkdir -p /app/uploads /app/data

ENV PORT=8080
ENV KATHA_DB_PATH=/app/data/katha.db
ENV KATHA_UPLOAD_DIR=/app/uploads

EXPOSE 8080
CMD ["python", "server.py"]
