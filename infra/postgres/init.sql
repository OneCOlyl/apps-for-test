-- Отдельная БД на каждую реализацию: нагрузка на одну не влияет на данные другой.
CREATE DATABASE payments_go;
CREATE DATABASE payments_node;
CREATE DATABASE payments_java;
CREATE DATABASE payments_rust;

\c payments_go
\i /docker-entrypoint-initdb.d/schema.sql.inc
\c payments_node
\i /docker-entrypoint-initdb.d/schema.sql.inc
\c payments_java
\i /docker-entrypoint-initdb.d/schema.sql.inc
\c payments_rust
\i /docker-entrypoint-initdb.d/schema.sql.inc
