#!/usr/bin/env python
import os
import sys


def main():
    if os.environ.get("ZANI_QUALITY_GATE") == "1":
        import environ

        # Gate subprocesses must not fill missing settings from the working .env.
        environ.Env.read_env = classmethod(lambda *args, **kwargs: None)
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    from django.core.management import execute_from_command_line

    execute_from_command_line(sys.argv)


if __name__ == "__main__":
    main()
