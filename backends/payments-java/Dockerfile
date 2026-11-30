FROM maven:3-eclipse-temurin-21 AS build
WORKDIR /src
COPY pom.xml .
RUN --mount=type=cache,target=/root/.m2 mvn -q -B dependency:go-offline
COPY src ./src
RUN --mount=type=cache,target=/root/.m2 mvn -q -B package -DskipTests

# Рантайм JDK 25, а не 21: в JDK 24+ (JEP 491) synchronized больше не «пинит» virtual thread
# к carrier-потоку. На JDK 21 при cpus=2 p99 был 3 с вместо 18 мс (docs/theory/06).
FROM eclipse-temurin:25-jre
WORKDIR /app
COPY --from=build /src/target/app.jar app.jar
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "app.jar"]
