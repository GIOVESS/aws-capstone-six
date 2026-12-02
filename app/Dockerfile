FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv
COPY requirements.txt .
RUN pip install -r requirements.txt && useradd -r -u 10001 appuser
COPY cap6app ./cap6app
USER appuser
EXPOSE 8080
# A long timeout because /api/burn deliberately keeps a request busy for up to a minute during the failure test.
CMD ["gunicorn", "--bind", "0.0.0.0:8080", "--workers", "2", "--threads", "4", "--timeout", "120", "cap6app.main:create_app()"]
