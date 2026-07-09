FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install
COPY . .
EXPOSE 3456
ENV PORT=3456
CMD ["node", "server.js"]
