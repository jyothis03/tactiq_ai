from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from backend.app.api.predict import router as predict_router
from backend.app.core.config import settings

app = FastAPI(
    title="TactiqAI — Premier League Pre-Match Intelligence",
    description="Scheduled football ingestion in PostgreSQL + tool-calling LLM pre-match reports",
    version="0.2.0",
)

default_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://localhost:5175",
]
extra_origins = [
    o.strip() for o in settings.allowed_origins.split(",") if o.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=default_origins + extra_origins,
    allow_origin_regex=r"https://.*\.netlify\.app",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(predict_router)


@app.api_route("/", methods=["GET", "HEAD"])
async def root():
    return {"status": "online", "message": "TactiqAI Premier League API is running"}


@app.api_route("/health", methods=["GET", "HEAD"])
async def health_check():
    return {"status": "healthy"}
