echo "$PUBLIC_KEY" > /etc/ssh/test_key.pub
exec /usr/sbin/sshd -D -e -o AuthorizedKeysFile=/etc/ssh/test_key.pub
