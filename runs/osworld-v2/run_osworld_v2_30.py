"""Local entry point for the paired OSWorld-V2 scheduler."""
import runpy
from pathlib import Path
import sys

directory = Path(__file__).resolve().parents[2] / "evals" / "osworld-v2"
sys.path.insert(0, str(directory))
runpy.run_path(str(directory / "run_osworld_v2_30.py"), run_name="__main__")
