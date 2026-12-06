FROM public.ecr.aws/lambda/python:3.12

COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:0.9.1 /lambda-adapter /opt/extensions/lambda-adapter

WORKDIR /var/task
COPY requirements.lock ./
RUN pip install --no-cache-dir -r requirements.lock
COPY app ./app

RUN groupadd --system app && useradd --system --gid app --home-dir /var/task app \
    && chown -R app:app /var/task
USER app

ENV PYTHONUNBUFFERED=1
ENV PORT=8080
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8080"]
