@echo off
REM Deploy Relay to Cloud Run.
REM
REM Requires: gcloud CLI, signed in, with a project selected.
REM   gcloud auth login
REM   gcloud config set project YOUR_PROJECT_ID
REM
REM Then run this file from the repository root, or copy the command below.

setlocal
set SERVICE=relay
set REGION=asia-south1

echo Deploying %SERVICE% to Cloud Run in %REGION% ...
call gcloud run deploy %SERVICE% ^
  --source . ^
  --region %REGION% ^
  --allow-unauthenticated ^
  --port 8080 ^
  --memory 256Mi ^
  --cpu 1 ^
  --max-instances 4 ^
  --quiet

if errorlevel 1 (
  echo.
  echo Deploy failed. Check that gcloud is signed in and a project is set:
  echo   gcloud auth login
  echo   gcloud config set project YOUR_PROJECT_ID
  exit /b 1
)

echo.
echo Deployed. The service URL is printed above and again here:
call gcloud run services describe %SERVICE% --region %REGION% --format "value(status.url)"
endlocal
