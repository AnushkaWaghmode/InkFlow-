import logging
import os
import shutil
import uuid
from pathlib import Path


logger = logging.getLogger(__name__)

DEFAULT_RECORDINGS_DIR = Path(__file__).resolve().parents[1] / "recordings"

RECORDINGS_DIR = Path(
    os.getenv("INKFLOW_RECORDINGS_DIR", str(DEFAULT_RECORDINGS_DIR))
).expanduser().resolve()


def recording_directory(recording_id: str) -> Path:
    canonical_id = str(uuid.UUID(recording_id))
    path = (RECORDINGS_DIR / canonical_id).resolve()
    if RECORDINGS_DIR not in path.parents:
        raise ValueError("Recording path is outside the recording store")
    return path


def chunk_directory(recording_id: str) -> Path:
    return recording_directory(recording_id) / "chunks"


def chunk_path(recording_id: str, chunk_index: int) -> Path:
    if isinstance(chunk_index, bool) or not isinstance(chunk_index, int) or chunk_index < 0:
        raise ValueError("Invalid chunk index")
    directory = chunk_directory(recording_id)
    path = (directory / f"{chunk_index:08d}.part").resolve()
    recording_dir = recording_directory(recording_id)
    if recording_dir not in path.parents:
        raise ValueError("Chunk path is outside the recording directory")
    return path


def media_path(recording_id: str) -> Path:
    canonical_id = str(uuid.UUID(recording_id))
    return recording_directory(recording_id) / f"{canonical_id}.webm"


def prepare_recording(recording_id: str) -> None:
    chunk_directory(recording_id).mkdir(parents=True, exist_ok=True)


def assemble_recording(recording_id: str, chunk_count: int) -> tuple[Path, int]:
    if isinstance(chunk_count, bool) or not isinstance(chunk_count, int) or chunk_count < 0:
        raise ValueError("Invalid chunk count")

    target = media_path(recording_id)
    directory = recording_directory(recording_id)
    directory.mkdir(parents=True, exist_ok=True)
    temporary = directory / f"{target.name}.{uuid.uuid4().hex}.tmp"
    total_bytes = 0

    try:
        with temporary.open("xb") as output:
            for index in range(chunk_count):
                part = chunk_path(recording_id, index)
                with part.open("rb") as source:
                    shutil.copyfileobj(source, output, length=1024 * 1024)
                total_bytes += part.stat().st_size
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, target)
    except Exception:
        try:
            temporary.unlink(missing_ok=True)
        except OSError:
            logger.warning("Could not remove temporary recording file: %s", temporary, exc_info=True)
        raise

    try:
        shutil.rmtree(chunk_directory(recording_id))
    except FileNotFoundError:
        pass
    except OSError:
        logger.warning("Could not clean recording chunks for %s", recording_id, exc_info=True)

    return target, total_bytes


def remove_recording_files(recording_id: str) -> None:
    directory = recording_directory(recording_id)
    try:
        shutil.rmtree(directory)
    except FileNotFoundError:
        pass
    except OSError:
        logger.warning("Could not remove recording directory: %s", directory, exc_info=True)
        raise
