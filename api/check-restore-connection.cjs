const mysql = require("mysql2/promise");

async function main() {
  let password = "";
  for await (const chunk of process.stdin) password += chunk;
  password = password.replace(/\r?\n$/, "");

  const connection = await mysql.createConnection({
    host: "103.6.244.210",
    port: 3306,
    user: "c2coffee_restore_verify",
    password,
    database: "c2coffee_restore_verify",
    ssl: { rejectUnauthorized: true },
    connectTimeout: 10000
  });

  const [rows] = await connection.query(
    "SELECT CURRENT_USER() AS authenticated_user, DATABASE() AS selected_database"
  );
  console.table(rows);
  await connection.end();
}

main().catch(err => {
  console.error("Connection failed:", err.code || err.message);
  process.exitCode = 1;
});
