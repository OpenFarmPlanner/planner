## Projets

Un projet contient toutes les données d’une ferme : surfaces, cultures, séries, récoltes et fournisseurs. Vous pouvez travailler dans plusieurs projets.

- Le sélecteur de projet de la barre supérieure ouvre un autre projet ou en crée un avec **Nouveau projet**.
- Un projet supprimé reste 30 jours dans la **Corbeille** du sélecteur de projet et peut être restauré jusque-là.

### Unités

Sous **Paramètres du projet → Général → Unités**, un administrateur choisit **Métriques** (m, cm, m², kg) ou **Américaines** (pi, po, pi², lb). Le choix vaut pour toutes les personnes du projet et ne change que l’affichage et la saisie, aucune valeur enregistrée. Un projet créé avec **Nouveau projet** démarre en unités métriques, ou en unités américaines si la langue de l’application est **English (US)**. Les fichiers d’import et d’export restent métriques. Ce manuel utilise les unités métriques.

## Travailler en équipe

1. Ouvrez le menu en haut à droite et choisissez **Paramètres du projet**.
2. Sous **Inviter une personne**, saisissez l’adresse e-mail, choisissez le rôle **Membre** ou **Administrateur** et confirmez avec **Inviter**.
3. La personne invitée reçoit un e-mail et rejoint le projet.

Chaque personne du projet a le rôle **Membre** ou **Administrateur** ; il reste toujours au moins un administrateur. Les modifications des autres apparaissent sans recharger la page. **Rôles et droits** dans la section **Membres** ouvre la comparaison à tout moment :

- **Membre :** consulte, crée, modifie et supprime les données courantes du projet (surfaces de culture, cultures, séries, récoltes, tâches et fournisseurs), gère les saisons et le modèle de saison, exporte les données du projet, consulte la liste des membres et l’historique des versions, et annule ses propres déplacements dans la vue graphique.
- **Administrateur :** dispose de tous les droits d’un membre et peut en plus modifier les paramètres du projet (nom, termes régionaux, devise par défaut, unités, dimensions par défaut des planches, planification des cultures, bibliothèque de cultures), inviter des personnes, révoquer des invitations, modifier le rôle d’autres membres ou les retirer, restaurer des versions antérieures dans l’historique, et supprimer le projet ou le restaurer sous 30 jours.

Le rôle **Administrateur** s’applique uniquement à ce projet — pas à l’administration de la plateforme, à la modération de la bibliothèque publique de cultures ni aux jetons API.

## Historique des versions

Chaque modification est enregistrée et reste traçable. **Ouvrir l’historique des versions** dans le menu en haut à droite (`Alt` + `V`) montre qui a modifié quoi et quand, et restaure des états antérieurs.

## Saisons

Les séries appartiennent toujours à une saison. Les saisons régulières durent douze mois et commencent le premier jour du mois défini dans le **modèle de saison**, par exemple le 1er janvier ou le 1er octobre.

- Le **sélecteur de saison** de la barre supérieure affiche la saison active. Vous y changez de saison ou créez la suivante.
- Modifiez le modèle de saison dans les **Paramètres du projet**. Le changement ne s’applique qu’aux saisons créées ensuite.
- Les dates de plantation d’une série se situent dans sa saison.

### Créer une nouvelle saison

1. Ouvrez le sélecteur de saison et choisissez la proposition **Créer la saison …**.
2. Activez **Copier les plans de culture** pour partir des séries de la saison précédente.
3. Confirmez avec **Créer**.

Si le modèle ne suit pas directement la dernière saison, choisissez de garder l’écart ou le chevauchement, de créer une saison de transition ou de fixer vous-même le début.

Si une saison de cette période a été supprimée auparavant, **Créer** la restaure avec ses séries. La boîte de dialogue indique leur nombre et **Copier les plans de culture** est d’abord désactivé. Si vous l’activez, les séries copiées s’ajoutent.

### Reprendre les données d’une saison antérieure

**Copier les données** dans le menu d’une saison copie les séries d’une saison antérieure :

1. Choisissez la **Saison source**.
2. Facultatif : **Utiliser les dates réelles pour la planification**. En l’absence de date réelle, la date prévue est reprise.
3. Vérifiez l’**Aperçu**. Il indique combien de séries sont ajoutées et lesquelles ne tiennent pas dans la saison cible. Dans l’aperçu, vous pouvez déplier les séries qui perdent leur placement graphique : culture, planches et, s’ils changent, surface et nombre de plants. Il en va de même pour l’aperçu affiché à la création d’une saison. Les séries dont la surface de culture n’est pas disponible dans la saison cible sont comptées à part.
4. En cas de conflits de rotation des cultures, choisissez **Copier sans planche**, **Copier malgré tout sur les mêmes planches** ou **Ne pas copier**.

Les séries pluriannuelles se poursuivent et restent dans leur saison d’origine. Dans les saisons suivantes, leurs données de planification restent en lecture seule (modifiez-les dans la saison d’origine), mais vous pouvez ajouter et modifier des notes et des photos directement.

Lorsque la **rotation des parcelles** est activée, les parcelles d’un groupe peuvent avoir un nombre différent de planches. Les planches sont associées dans l’ordre configuré ; les séries des planches excédentaires sont copiées sans planche (surface inchangée) et les plantations individuelles correspondantes ne sont pas copiées. Les dispositions graphiques sont conservées telles quelles dès que toutes leurs parties tiennent dans la planche cible sans chevauchement.
