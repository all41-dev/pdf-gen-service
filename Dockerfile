# ---- Build stage: compile TypeScript ----
FROM node:22-bookworm-slim AS build
WORKDIR /app

 
# Install all dependencies (including dev) first, so this layer is cached
COPY package*.json ./
RUN npm ci
 
# Copy TypeScript config(s) and source, then compile to dist/
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build
 
# ---- Runtime stage: what actually ships ----
FROM node:22-bookworm-slim
 
# XeLaTeX, the LaTeX packages used by the invoice/offer templates, and fonts.
# Each package below provides the .sty files listed next to it:
#   texlive-xetex              xelatex (+ fontspec engine)
#   texlive-latex-base         fancyhdr, geometry, graphicx, hyperref, amsmath, helvet, hhline, tabularx
#   texlive-latex-recommended  fontspec, xcolor, booktabs, scrextend
#   texlive-latex-extra        draftwatermark, titlesec, changepage, needspace, totpages, xltabular
#   texlive-fonts-recommended  base fonts
#   texlive-science            siunitx
#   texlive-pictures           tikz, qrcode (used by qrbill)
#   texlive-lang-french        babel french
#   texlive-publishers         qrbill (Swiss QR-bill)
#   ttf-mscorefonts-installer  real Microsoft core fonts, including Arial (from the contrib
#                              component; it downloads them at build time and needs network)
#   fonts-liberation           fallback font
#
# The base image only enables "main"; enable "contrib" for ttf-mscorefonts-installer.
# Accepting the MS core fonts EULA is required; it is preseeded here so the build is non-interactive.
RUN sed -i -E 's/^Components: main$/Components: main contrib/' /etc/apt/sources.list.d/debian.sources 2>/dev/null; \
    sed -i -E '/^deb /s/ main$/ main contrib/' /etc/apt/sources.list 2>/dev/null; \
    apt-get update && \
    echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections && \
    apt-get install -y --no-install-recommends \
      texlive-xetex \
      texlive-latex-base \
      texlive-latex-recommended \
      texlive-latex-extra \
      texlive-fonts-recommended \
      texlive-science \
      texlive-pictures \
      texlive-lang-french \
      texlive-publishers \
      fontconfig \
      ttf-mscorefonts-installer \
      fonts-liberation \
    && fc-cache -f \
    && fc-match Arial | grep -q -i "arial" \
    && rm -rf /var/lib/apt/lists/*
 
WORKDIR /app
ENV NODE_ENV=production
ENV openin_any=p
 
# Runtime dependencies only
COPY package*.json ./
RUN npm ci --omit=dev
 
# Compiled code from the build stage
COPY --from=build /app/dist ./dist
 
# Run as an unprivileged user
USER node
 
EXPOSE 3100

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://localhost:3100/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/dist/index.js"]