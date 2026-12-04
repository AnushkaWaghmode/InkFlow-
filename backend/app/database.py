
import os

from dotenv import load_dotenv
from sqlalchemy import URL, create_engine
from sqlalchemy.orm import declarative_base, sessionmaker


load_dotenv()


def get_int_env(name: str, default: int, minimum: int = 1) -> int:
    value = int(os.getenv(name, str(default)))

    if value < minimum:
        raise ValueError(f"{name} must be at least {minimum}")

    return value


# Production can provide a complete DATABASE_URL.
# Local development can continue using individual DB_* variables.
database_url = os.getenv("DATABASE_URL")

if database_url:
    # Hosted PostgreSQL providers may return postgres:// or postgresql://.
    # Pin the driver explicitly so deployments consistently use psycopg2.
    if database_url.startswith("postgres://"):
        database_url = database_url.replace("postgres://", "postgresql+psycopg2://", 1)
    elif database_url.startswith("postgresql://"):
        database_url = database_url.replace("postgresql://", "postgresql+psycopg2://", 1)
    DATABASE_URL = database_url
else:
    db_password = os.getenv("DB_PASSWORD")

    if not db_password:
        raise RuntimeError(
            "Database password is missing. Set DB_PASSWORD or DATABASE_URL."
        )

    DATABASE_URL = URL.create(
        drivername="postgresql+psycopg2",
        username=os.getenv("DB_USER", "postgres"),
        password=db_password,
        host=os.getenv("DB_HOST", "localhost"),
        port=get_int_env("DB_PORT", 5432),
        database=os.getenv("DB_NAME", "inkflow_db"),
    )


# Connection pool configuration
POOL_SIZE = get_int_env("DB_POOL_SIZE", 5)
MAX_OVERFLOW = get_int_env("DB_MAX_OVERFLOW", 10, minimum=0)
POOL_TIMEOUT = get_int_env("DB_POOL_TIMEOUT", 30)
POOL_RECYCLE = get_int_env("DB_POOL_RECYCLE", 1800)


engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,
    pool_size=POOL_SIZE,
    max_overflow=MAX_OVERFLOW,
    pool_timeout=POOL_TIMEOUT,
    pool_recycle=POOL_RECYCLE,
    connect_args={
        "connect_timeout": get_int_env("DB_CONNECT_TIMEOUT", 10),
    },
)


SessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    bind=engine,
)


Base = declarative_base()


def get_db():
    db = SessionLocal()

    try:
        yield db

    except Exception:
        db.rollback()
        raise

    finally:
        db.close()
