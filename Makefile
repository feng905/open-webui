
ifneq ($(shell which docker-compose 2>/dev/null),)
    DOCKER_COMPOSE := docker-compose
else
    DOCKER_COMPOSE := docker compose
endif

install:
	$(DOCKER_COMPOSE) up -d

remove:
	@chmod +x confirm_remove.sh
	@./confirm_remove.sh

start:
	$(DOCKER_COMPOSE) start
startAndBuild: 
	$(DOCKER_COMPOSE) up -d --build

stop:
	$(DOCKER_COMPOSE) stop

update:
	# Calls the LLM update script
	chmod +x update_ollama_models.sh
	@./update_ollama_models.sh
	@git pull
	$(DOCKER_COMPOSE) down
	# Make sure the ollama-webui container is stopped before rebuilding
	@docker stop open-webui || true
	$(DOCKER_COMPOSE) up --build -d
	$(DOCKER_COMPOSE) start

# ===== 镜像构建 / 推送到腾讯云 CCR =====
# 生产镜像只有一个（前端在构建阶段编译进镜像，由后端同端口托管），
# 不要推送 docker-compose.dev.yaml 里的两个 :local 开发镜像。
#
#   make login          # 登录 CCR（用户名/密码在腾讯云控制台「容器镜像服务 > 访问凭证」）
#   make build-image    # 构建镜像并加载到本地
#   make push           # 推送 version + latest 两个 tag
#   make release        # build-image + push
#   make release-multi  # 构建 amd64/arm64 多架构并直接推送（不落本地）
#
# 本机是 arm64，而腾讯云 CVM 一般是 amd64，所以 PLATFORM 默认 linux/amd64。
# 变量覆盖示例：
#   make release TAG=0.13.5-fix1
#   make release PLATFORM=linux/arm64
#   make release BUILD_ARGS="--build-arg USE_OLLAMA=true"

REGISTRY   ?= ccr.ccs.tencentyun.com/feng905
IMAGE_NAME ?= open-webui
IMAGE      := $(REGISTRY)/$(IMAGE_NAME)
REGISTRY_HOST := $(firstword $(subst /, ,$(REGISTRY)))
VERSION    := $(shell grep -m1 '"version"' package.json | sed -E 's/.*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\1/')
TAG        ?= $(if $(VERSION),$(VERSION),dev)
PLATFORM   ?= linux/amd64
# 本地构建默认走国内 Debian 镜像，避开 deb.debian.org 偶发的 502。
# 想用官方源：make ... APT_MIRROR=
APT_MIRROR ?= mirrors.tuna.tsinghua.edu.cn
BUILD_ARGS ?=

.PHONY: login build-image push release release-multi

login:
	docker login $(REGISTRY_HOST)

build-image:
	docker buildx build \
		--platform $(PLATFORM) \
		-t $(IMAGE):$(TAG) \
		-t $(IMAGE):latest \
		$(BUILD_ARGS) --build-arg APT_MIRROR=$(APT_MIRROR) --load .

push:
	docker push $(IMAGE):$(TAG)
	docker push $(IMAGE):latest

release: build-image push

release-multi:
	docker buildx build \
		--platform linux/amd64,linux/arm64 \
		-t $(IMAGE):$(TAG) \
		-t $(IMAGE):latest \
		$(BUILD_ARGS) --build-arg APT_MIRROR=$(APT_MIRROR) --push .

