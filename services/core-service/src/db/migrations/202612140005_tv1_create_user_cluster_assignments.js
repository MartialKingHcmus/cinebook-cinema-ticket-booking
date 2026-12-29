export async function up(knex) {
  await knex.raw(`
    CREATE TABLE user_cluster_assignments (
      id uuid CONSTRAINT pk_user_cluster_assignments PRIMARY KEY,
      user_id uuid NOT NULL CONSTRAINT fk_user_cluster_assignments_user
        REFERENCES users (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      cluster_id uuid NOT NULL CONSTRAINT fk_user_cluster_assignments_cluster
        REFERENCES cinema_clusters (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      assignment_role text NOT NULL CONSTRAINT ck_user_cluster_assignments_role
        CHECK (assignment_role IN ('staff', 'manager')),
      active boolean NOT NULL DEFAULT true,
      CONSTRAINT uq_user_cluster_assignments_scope UNIQUE (user_id, cluster_id, assignment_role)
    );
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('user_cluster_assignments');
}
