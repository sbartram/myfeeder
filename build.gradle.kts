plugins {
	java
	id("org.springframework.boot") version "4.0.11"
	id("io.spring.dependency-management") version "1.1.7"
	id("pl.allegro.tech.build.axion-release") version "1.21.1"
}

group = "org.bartram"
version = scmVersion.version
description = "Feed Manager"

java {
	toolchain {
		languageVersion = JavaLanguageVersion.of(25)
	}
}

configurations {
	compileOnly {
		extendsFrom(configurations.annotationProcessor.get())
	}
}

repositories {
	mavenCentral()
}

extra["springAiVersion"] = "2.0.1"
extra["springCloudVersion"] = "2025.1.3"
extra["typesafeVersion"] = "0.1.0"

dependencies {
	implementation("org.springframework.boot:spring-boot-starter-actuator")
	implementation("org.springframework.boot:spring-boot-starter-cache")
	implementation("org.springframework.boot:spring-boot-starter-data-jdbc")
	implementation("org.springframework.boot:spring-boot-starter-data-redis")
	implementation("org.springframework.boot:spring-boot-starter-restclient")
	// Pins the auto-configured RestClient transport to Reactor Netty (Spring AI 2.0.0-M2 used to bring it in transitively)
	implementation("io.projectreactor.netty:reactor-netty-http")
	implementation("org.springframework.boot:spring-boot-starter-webmvc")
	implementation("org.springframework.ai:spring-ai-starter-model-anthropic")

	// Activates Resilience4j's @CircuitBreaker/@Retry aspects (resilience4j registers them only when AspectJ is on the classpath)
	implementation("org.springframework.boot:spring-boot-starter-aspectj")
	// Not in any BOM, so the version is explicit; myfeeder owns the TypeSafeClient bean (Pattern A)
	implementation("org.springaicommunity:spring-ai-starter-typesafe:${property("typesafeVersion")}")
	implementation("org.springframework.cloud:spring-cloud-starter-circuitbreaker-resilience4j")
	implementation("com.rometools:rome:2.1.0")
	implementation("com.rometools:rome-modules:2.1.0")
	implementation("net.dankito.readability4j:readability4j:1.0.8")
	implementation("org.springframework.boot:spring-boot-starter-flyway")
	implementation("org.flywaydb:flyway-database-postgresql")
	compileOnly("org.projectlombok:lombok")
	developmentOnly("org.springframework.boot:spring-boot-docker-compose")
	runtimeOnly("org.postgresql:postgresql")
	runtimeOnly("io.netty:netty-resolver-dns-classes-macos")
	runtimeOnly("io.netty:netty-resolver-dns-native-macos::osx-aarch_64")
	runtimeOnly("io.netty:netty-resolver-dns-native-macos::osx-x86_64")
	developmentOnly("org.springframework.ai:spring-ai-spring-boot-docker-compose")
	annotationProcessor("org.springframework.boot:spring-boot-configuration-processor")
	annotationProcessor("org.projectlombok:lombok")
	testImplementation("org.springframework.boot:spring-boot-starter-actuator-test")
	testImplementation("org.springframework.boot:spring-boot-starter-cache-test")
	testImplementation("org.springframework.boot:spring-boot-starter-data-jdbc-test")
	testImplementation("org.springframework.boot:spring-boot-starter-data-redis-test")
	testImplementation("org.springframework.boot:spring-boot-starter-restclient-test")
	testImplementation("org.springframework.boot:spring-boot-starter-webmvc-test")
	testImplementation("org.springframework.boot:spring-boot-testcontainers")

	testImplementation("org.testcontainers:testcontainers-junit-jupiter")
	testImplementation("org.testcontainers:testcontainers-postgresql")
	testRuntimeOnly("org.junit.platform:junit-platform-launcher")
}

dependencyManagement {
	imports {
		mavenBom("org.springframework.ai:spring-ai-bom:${property("springAiVersion")}")
		mavenBom("org.springframework.cloud:spring-cloud-dependencies:${property("springCloudVersion")}")
	}
}

val gitPushRelease by tasks.registering(Exec::class) {
	commandLine("git", "push", "--follow-tags", "origin", "HEAD")
}

tasks.named("release") {
	actions.clear()
	dependsOn("createRelease")
	finalizedBy(gitPushRelease)
}

tasks.named("pushRelease") {
	actions.clear()
	finalizedBy(gitPushRelease)
}

tasks.withType<Test> {
	useJUnitPlatform()
	environment("DOCKER_HOST", System.getenv("DOCKER_HOST") ?: "unix:///Users/scottb/.rd/docker.sock")
	environment("TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE", System.getenv("TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE") ?: "/var/run/docker.sock")
	environment("TESTCONTAINERS_RYUK_DISABLED", System.getenv("TESTCONTAINERS_RYUK_DISABLED") ?: "true")
}

val npmExec: String = sequenceOf("/opt/homebrew/bin/npm", "/usr/local/bin/npm")
	.firstOrNull { file(it).exists() } ?: "npm"

val npmInstall by tasks.registering(Exec::class) {
	workingDir = file("src/main/frontend")
	commandLine(npmExec, "install")
	inputs.file("src/main/frontend/package.json")
	inputs.file("src/main/frontend/package-lock.json")
	outputs.dir("src/main/frontend/node_modules")
}

val npmBuild by tasks.registering(Exec::class) {
	dependsOn(npmInstall)
	workingDir = file("src/main/frontend")
	commandLine(npmExec, "run", "build")
	inputs.dir("src/main/frontend/src")
	inputs.file("src/main/frontend/index.html")
	inputs.file("src/main/frontend/vite.config.ts")
	inputs.file("src/main/frontend/tsconfig.json")
	inputs.file("src/main/frontend/package-lock.json")
	outputs.dir("src/main/resources/static")
}

tasks.named("processResources") {
	dependsOn(npmBuild)
}

springBoot {
	buildInfo()
}

// The image is built from the Dockerfile (not bootBuildImage — see CLAUDE.md
// Gotchas re: Docker 29's containerd image store). The Dockerfile copies
// `build/libs/*.jar`, so keep that glob unambiguous by not emitting a -plain jar.
tasks.named<Jar>("jar") {
	enabled = false
}
