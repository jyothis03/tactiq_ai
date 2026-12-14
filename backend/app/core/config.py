from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "World Cup AI Tactical Predictor"
    gemini_api_key: str = ""
    groq_api_key: str = ""
    tavily_api_key: str = ""
    redis_url: str = "redis://localhost:6379"
    allowed_origins: str = ""

    # Phase 1: PostgreSQL (Neon) and football data providers
    database_url: str = ""
    database_url_unpooled: str = ""
    football_data_api_key: str = ""
    striker_api_key: str = ""

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore",
    )


settings = Settings()
