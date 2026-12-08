FROM node:22-alpine AS build
WORKDIR /src
# Контекст сборки — корень репозитория: теория живёт в docs/theory, UI — в frontends/,
# а сайт «Код» (/code/) показывает исходники всего репозитория.
COPY frontends/ ./frontends/
WORKDIR /src/frontends
RUN npm ci
# Остальной репозиторий — после npm ci: правка бэкенда не сбрасывает кэш зависимостей.
COPY . /src/
RUN npm run build
# Собираем все приложения в одно дерево: /out/<app>/
RUN mkdir -p /out && cp -r hub/. /out/ \
 && cp -r theory/dist /out/theory \
 && cp -r code/dist /out/code \
 && cp -r guide/dist /out/guide \
 && for d in lab-*; do if [ -d "$d/dist" ]; then cp -r "$d/dist" "/out/${d#lab-}"; fi; done \
 && if [ -d console/dist ]; then cp -r console/dist /out/console; fi

FROM nginx:1-alpine
COPY frontends/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /out /usr/share/nginx/html
