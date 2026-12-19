# Poker Club

Texas Hold'em No-Limit online com bots, para um clube privado.

- **Servidor:** Node.js + Express + Socket.IO + PostgreSQL (Railway)
- **App Android:** Capacitor (pasta `mobile/`), carrega a interface do servidor
- **Login por e-mail** com aprovação do administrador
- **Créditos em US$** liberados manualmente pelo administrador (1 crédito = US$ 1,00)
- **Bots** completam as mesas (até 5 jogadores por mesa de 6 lugares)

## Variáveis de ambiente

| Variável | Descrição |
|---|---|
| `DATABASE_URL` | URL do PostgreSQL |
| `JWT_SECRET` | segredo para os tokens de login |
| `ADMIN_EMAIL` | e-mail que vira administrador ao se cadastrar |

## Rodar localmente

```bash
npm install
DATABASE_URL=postgres://... JWT_SECRET=dev ADMIN_EMAIL=voce@exemplo.com npm start
npm test   # testes do motor de poker
```

## APK

```bash
cd mobile
npm install
npx cap sync android
cd android && ./gradlew assembleDebug
```
