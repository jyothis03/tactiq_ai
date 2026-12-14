from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    app_name: str = "TactiqAI Premier League Predictor"
    gemini_api_key: str = ""
    groq_api_key: str = ""
    tavily_api_key: str = ""
    redis_url: str = "redis://localhost:6379"
    allowed_origins: str = ""

    # PostgreSQL (Neon) and football data providers
    database_url: str = ""
    database_url_unpooled: str = ""
    football_data_api_key: str = ""
    striker_api_key: str = ""

    model_config = SettingsConfigDict(
        env_file=".env",
        extra="ignore",
    )

    @field_validator("*", mode="before")
    @classmethod
    def _strip_quotes_and_whitespace(cls, value):
        if isinstance(value, str):
            cleaned = value.strip()
            if len(cleaned) >= 2 and (
                (cleaned.startswith('"') and cleaned.endswith('"'))
                or (cleaned.startswith("'") and cleaned.endswith("'"))
            ):
                cleaned = cleaned[1:-1].strip()
            return cleaned
        return value


settings = Settings()
