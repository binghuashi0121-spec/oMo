#!/usr/bin/env bash
# Reviewed manually on the target Ubuntu host only. No writes, network
# requests, privilege elevation, configuration dumps or credential reads.
set -eu
export LC_ALL=C
if [[ $(uname -s) != Linux || ! -r /etc/os-release ]] ||
   ! grep -Eq '^ID="?ubuntu"?$' /etc/os-release; then
  echo 'Expected Ubuntu. Stopped.'
  exit 2
fi
date -u '+sample_utc=%Y-%m-%dT%H:%M:%SZ'
printf 'arch=%s\n' "$(uname -m)"
printf 'logical_cpu=%s\n' "$(nproc)"
awk '/^MemAvailable:/ {print "available_memory_kib=" $2}' /proc/meminfo
df -Pk / | awk 'NR==2 {print "root_available_kib=" $4}'
if [[ -e /var/run/reboot-required ]]; then echo reboot_flag=yes; else echo reboot_flag=no; fi
if [[ -d /var/www/example-site && ! -L /var/www/example-site &&
      -L /var/www/example-alias && $(readlink /var/www/example-alias) == /var/www/example-site &&
      -s /var/www/example-site/index.html ]]; then
  echo site_link_and_index=match
else
  echo site_link_and_index=review
fi
if systemctl is-active --quiet nginx 2>/dev/null; then echo nginx=active; else echo nginx=review; fi
for pkg in docker-ce docker.io docker-compose-plugin docker-compose-v2; do
  if version=$(dpkg-query -W -f='${Status} ${Version}' "$pkg" 2>/dev/null) &&
     [[ "$version" == "install ok installed "* ]]; then
    printf 'package_%s=%s\n' "$pkg" "${version##* }"
  else
    printf 'package_%s=unknown\n' "$pkg"
  fi
done
# Never print addresses or process arguments. A quiet port is not proof
# the cloud firewall allows it or that another deployment hasn't reserved it.
for port in 80 443 18100 18101 18102 18103; do
  if rows=$(ss -H -lnt "sport = :$port" 2>/dev/null); then
    if [[ -n "$rows" ]]; then state=listening; else state=no_listener; fi
  else
    state=unknown
  fi
  printf 'tcp_%s=%s\n' "$port" "$state"
done
echo 'Host observations only. Confirm off-host restore, permissions and approval separately.'
