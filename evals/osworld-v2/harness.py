"""Adapter for OSWorld-V2 lib_run_single, using an already reset QEMU guest."""
import logging
import json
import os
from types import SimpleNamespace

import requests
from desktop_env.controllers.python import PythonController
from desktop_env.controllers.setup import SetupController
from desktop_env.desktop_env import DesktopEnv
from lib_run_single import run_single_example
from mm_agents.agent import PromptAgent


class EndpointAgent(PromptAgent):
    """Only adapt transport. Prompting, history and action parsing belong to PromptAgent."""
    def call_llm(self, payload):
        self.turns += 1
        try:
            if self.transport != "api":
                from cli_solver import respond
                answer = respond(self.transport, payload)
                self.usage.append(dict(prompt_tokens=None, completion_tokens=None))
                return answer
            response = requests.post(self.endpoint + "/chat/completions",
                                     headers={"Authorization": "Bearer " + os.environ["AGENT_API_KEY"]}
                                     if os.getenv("AGENT_API_KEY") else {},
                                     json={**payload, "reasoning_effort": self.reasoning, "stream": False},
                                     timeout=120)
            response.raise_for_status()
            data = response.json()
            self.usage.append({k: (data.get("usage") or {}).get(k) for k in ("prompt_tokens", "completion_tokens")})
            return data["choices"][0]["message"]["content"]
        except Exception as error:
            self.failure = error
            raise


def setup(vm, task, directory):
    cache_dir = str(directory / "cache")
    (directory / "cache").mkdir()
    setup_ctrl = SetupController(vm_ip="127.0.0.1", server_port=vm.server_port,
                                 chromium_port=vm.chromium_port, vlc_port=vm.vlc_port,
                                 cache_dir=cache_dir)
    task.setup(setup_ctrl, use_proxy=False)
    controller = PythonController(vm_ip="127.0.0.1", server_port=vm.server_port)
    env = DesktopEnv.__new__(DesktopEnv)
    env.vm_ip = "127.0.0.1"
    env.os_type = "Ubuntu"
    env.screen_width = 1920
    env.screen_height = 1080
    env.server_port = vm.server_port
    env.chromium_port = vm.chromium_port
    env.vlc_port = vm.vlc_port
    env.vnc_port = 8006
    env.enable_proxy = False
    env.current_use_proxy = False
    env.client_password = "osworld-public-evaluation"
    env.cache_dir_base = cache_dir
    env.cache_dir = cache_dir
    env.headless = True
    env.require_a11y_tree = False
    env.require_terminal = False
    env.is_environment_used = True
    env.controller = controller
    env.setup_controller = setup_ctrl
    env.action_history = []
    env._set_task_info(task)

    env._step_no, env._traj_no = 0, 1
    env.action_space = "pyautogui"
    return env


class Delivered(Exception):
    """Stop immediately before the harness would invoke the hidden evaluator."""


class Episode:
    def __init__(self, env):
        self._get_obs = env._get_obs
        self.step = env.step
        self.user_simulator = env.user_simulator
        self.controller = SimpleNamespace(start_recording=lambda: None)

    def reset(self, task_config):
        # The scheduler owns reset. A correction continues from the delivered state.
        pass

    def evaluate(self):
        raise Delivered


def solve(env, instruction, budget, directory, config):
    directory.mkdir()
    agent = EndpointAgent(model=config["model"], observation_type="screenshot",
                          action_space=env.action_space, temperature=0,
                          client_password=env.client_password)
    agent.endpoint, agent.reasoning = config["endpoint"], config["reasoning"]
    agent.transport = config.get("harness", "api")
    agent.turns, agent.failure = 0, None
    agent.usage = []
    example = {"id": env.task_id, "instruction": instruction,
               "task_current_date": getattr(env.task_config, "task_current_date", None)}
    logger = logging.getLogger("desktopenv.example." + env.task_id)
    prior = set(logger.handlers)
    try:
        run_single_example(agent, Episode(env), example, budget, instruction,
                           SimpleNamespace(sleep_after_execution=1, checkpoint_eval_mode="off"),
                           str(directory), [])
    except Delivered:
        if agent.failure:
            raise agent.failure
        return agent.turns
    finally:
        (directory / "usage.json").write_text(json.dumps(agent.usage))
        for handler in set(logger.handlers) - prior:
            logger.removeHandler(handler)
            handler.close()
    raise RuntimeError("Missing OSWorld delivery")
