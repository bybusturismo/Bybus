#!/usr/bin/env bash
# Liga o Instagram da By Bus no sistema (dono, 14/12/2026): leitura diária de seguidores e posts, Direct e comentários.
# Antes: criar o app na Meta e gerar o token da conta (passo a passo em docs/produto/modulo-instagram.md).
# O token é pedido SEM aparecer na tela, conferido na Meta e guardado só no .env do servidor.
# Uso:
#   bash ligar-instagram.sh            liga (ou troca o token)
#   bash ligar-instagram.sh renovar    renova o token (vale 60 dias; o próprio script agenda a renovação todo dia 1º)
set -euo pipefail
ENV="/opt/bybus/implantacao/.env"
[ -f "$ENV" ] || { echo "Não achei $ENV."; exit 1; }
VERSAO="v23.0" # versão da API do Instagram (a confirmar na documentação da Meta)
definir() { if grep -q "^$1=" "$ENV"; then sed -i "s|^$1=.*|$1=$2|" "$ENV"; else echo "$1=$2" >> "$ENV"; fi; }
COMPOSE=(docker compose -f /opt/bybus/implantacao/docker-compose.yml --env-file "$ENV")
grep -q '^WHATSAPP_PROVEDOR=evolution' "$ENV" && COMPOSE+=(--profile whatsapp)
recriar() { "${COMPOSE[@]}" up -d --force-recreate api >/dev/null; } # a API só lê o .env ao ser recriada

if [ "${1:-}" = "renovar" ]; then
  ATUAL="$(grep '^INSTAGRAM_TOKEN=' "$ENV" | cut -d= -f2-)"
  [ -n "$ATUAL" ] || { echo "Instagram não está ligado."; exit 1; }
  RESP="$(curl -s -m 30 -G "https://graph.instagram.com/refresh_access_token" --data-urlencode "grant_type=ig_refresh_token" --data-urlencode "access_token=$ATUAL")"
  NOVO="$(echo "$RESP" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("access_token",""))
except Exception: print("")')"
  unset ATUAL RESP
  [ -n "$NOVO" ] || { echo "$(date -Is) renovação do token do Instagram FALHOU (rode bash ligar-instagram.sh de novo com um token novo)." | tee -a /opt/bybus/implantacao/estado/atualizacao.log; exit 1; }
  definir INSTAGRAM_TOKEN "$NOVO"; unset NOVO; chmod 600 "$ENV"; recriar
  echo "$(date -Is) token do Instagram renovado" | tee -a /opt/bybus/implantacao/estado/atualizacao.log
  exit 0
fi

echo "Cole o TOKEN de acesso do Instagram (gerado no painel da Meta; não aparece na tela) e aperte Enter:"
read -r -s TOKEN < /dev/tty; echo
TOKEN="$(echo "$TOKEN" | tr -d '[:space:]')"
[ ${#TOKEN} -ge 40 ] || { echo "Isso não parece um token do Instagram (curto demais). Nada foi alterado."; exit 1; }
case "$TOKEN" in *"|"*) echo "Caractere inválido. Nada foi alterado."; exit 1;; esac

# Confere o token na Meta e descobre sozinho o número da conta profissional (user_id) e o @ da conta.
RESP="$(curl -s -m 30 -G "https://graph.instagram.com/$VERSAO/me" --data-urlencode "fields=user_id,username,account_type" --data-urlencode "access_token=$TOKEN")"
read -r CONTA USUARIO TIPO ERRO < <(echo "$RESP" | python3 -c 'import json,sys
try:
  d=json.load(sys.stdin)
  print(d.get("user_id","-"), d.get("username","-"), d.get("account_type","-"), (d.get("error") or {}).get("message","-").replace(" ","_")[:80])
except Exception: print("- - - resposta_inválida")')
unset RESP
[[ "$CONTA" =~ ^[0-9]{5,30}$ ]] || { echo "A Meta não aceitou o token (${ERRO//_/ }). Gere outro no painel e tente de novo. Nada foi alterado."; exit 1; }
echo "Conta encontrada: @$USUARIO ($TIPO)."
read -r -p "É a conta da By Bus? (s/N): " OK < /dev/tty
case "$OK" in s|S|sim|SIM) ;; *) echo "Nada foi alterado."; exit 1;; esac

echo "Cole o SEGREDO DO APP do Instagram (App secret, em 'API setup with Instagram login'; não aparece na tela)."
echo "Ele serve para receber Direct e comentários. Se ainda não tiver, só aperte Enter (dá para colocar depois rodando este script de novo):"
read -r -s SEGREDO < /dev/tty; echo
SEGREDO="$(echo "$SEGREDO" | tr -d '[:space:]')"
case "$SEGREDO" in *"|"*) echo "Caractere inválido. Nada foi alterado."; exit 1;; esac

definir INSTAGRAM_TOKEN "$TOKEN"
definir INSTAGRAM_CONTA_ID "$CONTA"
[ -n "$SEGREDO" ] && definir INSTAGRAM_APP_SECRET "$SEGREDO"
# Token de verificação do webhook: um texto aleatório criado aqui (só serve para a Meta provar que é ela ao ligar o webhook).
if ! grep -q '^INSTAGRAM_WEBHOOK_VERIFY_TOKEN=' "$ENV"; then definir INSTAGRAM_WEBHOOK_VERIFY_TOKEN "$(openssl rand -hex 24)"; fi
chmod 600 "$ENV"; unset TOKEN SEGREDO
recriar

# Renovação automática do token (vale 60 dias): todo dia 1º, às 4h.
LINHA="0 4 1 * * bash /opt/bybus/implantacao/ligar-instagram.sh renovar >/dev/null 2>&1"
( crontab -l 2>/dev/null | grep -v 'ligar-instagram.sh renovar'; echo "$LINHA" ) | crontab -

DOMINIO="$(grep '^DOMINIO=' "$ENV" | cut -d= -f2-)"
echo
echo "PRONTO: Instagram @$USUARIO ligado. O token se renova sozinho todo dia 1º."
echo "1) Confira em https://$DOMINIO/marketing/instagram e clique em 'Atualizar agora'."
echo "2) Para Direct e comentários, no painel da Meta (Webhooks) use:"
echo "   URL de retorno:        https://$DOMINIO/api/webhooks/instagram"
echo "   Token de verificação:  $(grep '^INSTAGRAM_WEBHOOK_VERIFY_TOKEN=' "$ENV" | cut -d= -f2-)"
echo "   Campos: messages e comments."
