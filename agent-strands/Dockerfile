# AWS Lambda container for the Strands agent (AWS profile only).
# The Startup Stack runs agent/ (LangGraph) on Fly instead; see
# docs/self-host/aws.md. Build context is this directory.
FROM public.ecr.aws/lambda/python:3.12

WORKDIR ${LAMBDA_TASK_ROOT}

COPY requirements.txt ./
RUN pip install --no-cache-dir --target ${LAMBDA_TASK_ROOT} -r requirements.txt

COPY app ./app

# Lambda runtime handles the handler as this user locally/in RIE; verified
# invocation response is unchanged with USER set (semgrep missing-user).
USER 1000
CMD ["app.handler.lambda_handler"]
