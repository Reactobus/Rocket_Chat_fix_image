# app.js должен соответствовать тегу базового образа (извлечь из того же image: docker create + docker cp).
# Прод (2026-10): 8.9.0 с registry.rocket.chat; патч - 4 вставки (имена вложений x3 + микрофон в звонках).
FROM registry.rocket.chat/rocketchat/rocket.chat:8.9.0
COPY app.js /app/bundle/programs/server/app/app.js
