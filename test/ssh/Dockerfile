FROM debian:stable-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssh-server tmux zsh fish \
    && mkdir -p /run/sshd

# One user for each login shell
RUN for shell in bash zsh fish; do \
      useradd -m -s "$(command -v $shell)" "$shell-user" \
      && touch "/home/$shell-user/.zshrc"; \
    done

COPY start.sh /start.sh
CMD ["sh", "/start.sh"]
