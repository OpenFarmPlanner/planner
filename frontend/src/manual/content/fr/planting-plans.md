Une série définit quelle culture pousse sur quelle planche, et quand. Vous planifiez dans trois vues sous **Planification des cultures** : **Tableau**, **Calendrier** et [Graphique](manual:graphic). Elles affichent les séries de la saison active.

## Créer une série

1. Ouvrez **Planification des cultures → Tableau** et ajoutez une ligne avec l’icône plus.
2. Choisissez la culture et la variété.
3. Choisissez le **mode de culture** : **Semis direct**, **Plantation (plants autoproduits)** ou **Plantation de plants achetés**.
4. Saisissez la date de plantation – pour un semis direct, la date de semis – et choisissez la planche.
5. Saisissez la surface occupée ou le nombre de plants. L’autre valeur est calculée à partir de l’espacement.

Sur une culture, **Ajouter une série** ouvre la nouvelle série avec cette culture. Sans saison, le bouton des appareils tactiles vous fait d’abord créer la première saison.

Un clic droit duplique une série, par exemple pour un semis échelonné. Le champ de recherche et **Filtrer** retrouvent une entrée. Les trémas allemands se tapent aussi ae, oe, ue (« Moehre » trouve « Möhre »).

Sur mobile, le formulaire d’une nouvelle série présélectionne le **mode de culture** avec la culture. Un mode que vous choisissez vous-même reste quand vous changez de culture, si la nouvelle culture le propose. Comme dans le tableau, le formulaire ne propose que les modes de culture de la culture ; le mode enregistré d’une série reste, même si la culture ne le propose plus, jusqu’à ce que vous le changiez.

Chaque série a son propre **Type de planification**, au départ celui de sa culture. Affichez la colonne **Type de planification** via **Colonnes** pour le modifier ou filtrer ; sur mobile, vous le choisissez dans le formulaire de la série. Vous ne pouvez le modifier que dans la saison où la série a été créée et tant qu’aucune récolte n’est enregistrée. Lorsque vous choisissez une culture, la ligne affiche son type de planification ; celui que vous choisissez vous-même reste jusqu’à ce que vous changiez de culture.

Si la culture propose des [méthodes de culture](manual:crops), choisissez-en une sous **Mode de culture**, dans le tableau ou dans le formulaire de la série, par exemple « Semis direct · Oignon de semis ». La série reprend alors le mode de culture, les durées, les espacements et les périodes saisonnières de la méthode ; les dates calculées sont recalculées, les dates de récolte saisies restent. Une entrée « sans méthode » utilise les valeurs de la culture. Si vous passez à une culture qui n’a pas cette méthode, elle est retirée.

Si vous changez la culture, le mode de culture ou la méthode de culture dans une ligne, la date de semis, le début et la fin de récolte ainsi que le nombre de plants ou la surface sont mis à jour aussitôt. Entre la surface et le nombre de plants, la dernière valeur saisie reste et l’autre est calculée ; les cellules recalculées sont mises en évidence. Ce qui ne peut pas être calculé sans espacement ou durée reste vide. **Échap** rétablit toutes les valeurs. Le formulaire de la série calcule de la même façon.

## Changer de planche

Une série placée dans une planche en vue graphique peut aussi être déplacée vers une autre planche dans le tableau ou dans le formulaire. Si le placement, inchangé, tient à la même position dans la nouvelle planche et que celle-ci est libre sur la période, il la suit. Si la planche est trop petite, n’a ni longueur ni largeur ou si la position est occupée, une boîte de dialogue indique la raison. **Déplacer sans placement** change de planche et retire uniquement le placement ; la surface, les rangs et le nombre de plants sont conservés, et la surface de la planche est vérifiée comme d’habitude. Rien n’est décalé, tourné ni redimensionné automatiquement. Les plantes individuelles et les surfaces dessinées directement sur des parcelles ou des sites se modifient dans la [vue graphique](manual:graphic).

## Dates

- La date de semis, la date de plantation et le début de récolte sont liés : si vous modifiez l’un, les autres suivent.
- Pour les plants autoproduits, un début de pépinière saisi a priorité. Sinon, la date de semis découle de la date de plantation et de la durée en pépinière.
- Un semis direct n’a qu’une date, la date de semis. Elle figure sous **Semis**, et **Plantation** affiche « — ». Si une seule des deux colonnes est affichée, c’est elle qui montre la date. Le formulaire n’a que le champ de la date de semis.
- Si la récolte doit commencer un jour précis, saisissez-le sous **Début de récolte**, dans le tableau ou dans le formulaire de la série. La date de plantation découle de la durée de culture et, pour les plants autoproduits, la date de semis de la durée en pépinière. La fin de récolte est calculée. Le début de récolte est verrouillé si la durée de culture manque, si la série a une date de récolte fixe (à supprimer dans **Détails de la série**, sous **Modifier les dates de récolte**) ou si la pépinière, le semis ou la plantation est déjà enregistré. Si le début de récolte est fixe et que la fin de récolte ne l’est pas, la fin de récolte suit le début fixe augmenté de la durée de récolte. Pour les cultures permanentes, les mois de récolte annuels s’appliquent.
- La série utilise la durée de culture de son mode de culture. Les plants achetés comptent comme une plantation. Si la culture n’a de durée de culture que pour l’autre mode de culture, c’est celle-ci qui est utilisée, et une remarque au début de récolte indique celle qui manque. Dans le tableau, la date est alors soulignée en pointillé. Si vous saisissez la durée manquante dans la [culture](manual:crops), les dates des séries existantes suivent et la remarque disparaît. Les dates de récolte fixes restent.
- Les dates de plantation se situent dans la saison active.
- Pendant que vous saisissez une date de semis ou de plantation prévue, le champ affiche la période recommandée, si la culture en a une. Pour les plants autoproduits, le semis affiche la période de pépinière et la plantation la période de plantation. L’avertissement vérifie les deux dates.
- Si une date de semis ou de plantation se situe hors des périodes saisonnières applicables de la culture (pour l’environnement de culture de la parcelle, sinon générales), un avertissement orange indique la période recommandée. Avec une méthode de culture, ses périodes s’appliquent. L’enregistrement reste possible sans confirmation supplémentaire.

## Surface et nombre de plants

Une surface vide ou **max** utilise la surface encore disponible sur la planche. S’il ne reste rien de libre, une boîte de dialogue l’indique. Dans une nouvelle ligne du tableau, le choix d’une planche propose la surface libre avec le nombre de plants. La proposition suit la planche et les dates jusqu’à ce que vous saisissiez vous-même une surface ou un nombre de plants.

Sans rangs, le nombre de plants est estimé à partir de la surface et de l’espacement (≈). Si vous définissez des rangs dans les détails, il correspond au nombre de rangs × plants par rang.

> Exemple : 3 rangs de 5 m avec 25 cm d’espacement sur le rang donnent 3 × 20 = 60 plants.

Dans l’éditeur de rangs, vous pouvez aussi saisir un total fixe dans le champ **Plants**, par exemple pour un lot de plants achetés. La dernière valeur saisie reste toujours fixe et le champ calculé porte la mention **auto**. Saisir un nombre de plants adapte d’abord la longueur de rang ; saisir ensuite une longueur de rang adapte l’espacement sur le rang (arrondi à l’inférieur pour que tous les plants tiennent). Modifier ensuite l’espacement sur le rang ou le nombre de rangs adapte à nouveau la longueur de rang ; vider **Plants** revient au calcul automatique d’après les rangs. La longueur de rang et l’espacement sur le rang reprennent alors les dernières valeurs que vous avez saisies, sinon celles de l’ouverture de l’éditeur. Si vous avez déjà saisi un nombre de plants dans le tableau, **Définir des rangs** le conserve et propose le plus petit nombre de rangs adapté. Si les rangs dépassent la longueur mesurée de la planche, un message indique le nombre maximal de plants qui tiennent. Pendant la saisie, une indication sous **Surface occupée** donne la surface libre de la planche si les rangs en demandent plus, et une autre sous **Longueur de rang** donne la longueur du côté de la planche que suivent les rangs s’ils sont plus longs. Ces indications ne bloquent pas **Enregistrer**. Si autant de rangs ne tiennent pas côte à côte dans la planche avec leur espacement, ou si un rang est plus court que l’espacement sur le rang, l’éditeur vous avertit ; vous pouvez tout de même enregistrer.

Lorsque vous modifiez le nombre de rangs, leur longueur ou l’espacement entre les rangs dans les détails, le champ modifiable **Surface occupée** suit la formule rangs × longueur × espacement entre les rangs (arrondie, sans dépasser la surface mesurée de la planche). Si la bande restante à côté des rangs est plus étroite qu’un espacement entre les rangs, ce côté compte comme entièrement occupé. L’espacement sur le rang ne change pas la surface ; sans espacement entre les rangs connu, la surface reste inchangée. Une valeur saisie manuellement (dans l’éditeur de rangs ou dans le tableau) est mémorisée sans afficher d’avertissement d’écart jusqu’à ce que le nombre, la longueur ou l’espacement entre les rangs change à nouveau. Dans l’éditeur de rangs, une surface calculée porte la mention **auto**. Vider le champ rétablit la surface calculée d’après les rangs, qui les suit à nouveau ; sans espacement entre les rangs connu, la surface précédente de la série revient. Les rangs et la surface sont enregistrés ensemble et un agrandissement est vérifié par rapport à la surface libre de la planche. Les séries existantes ne changent jamais automatiquement : si la surface enregistrée d’une ancienne série en rangs diffère de cette règle, un message neutre propose de l’ajuster en un clic sans modifier les rangs, les espacements ni le nombre de plants.

Affichez la colonne **Mètres de planche** (**Pieds de planche** en unités américaines) via **Colonnes**. Elle indique surface ÷ largeur de planche, c’est-à-dire la longueur d’une planche entièrement utilisée avec cette surface – ni la longueur occupée d’une planche partiellement utilisée, ni la longueur totale des rangs. Saisir des mètres de planche modifie la surface et le nombre de plants. La largeur de la planche à la date de plantation s’applique ; sans planche, la largeur de planche par défaut des paramètres du projet (≈). Si aucune largeur n’est enregistrée pour la planche, le champ reste vide. Il en va de même si la largeur n’est enregistrée qu’à partir d’une date postérieure à la date de plantation ; l’infobulle indique cette date.

La colonne en lecture seule **Rangs** s’affiche aussi via **Colonnes**. Elle indique le nombre de rangs de la série. Sans rangs, elle affiche « — » avec une explication. Les rangs se définissent dans les détails ou, pour les séries placées, dans la vue graphique.

Vous pouvez également afficher la colonne en lecture seule **Récolte attendue** via **Colonnes**. Elle affiche la quantité calculée dans l’**Unité de récolte par défaut** de la culture (en pièces ou bottes entières grâce au poids moyen, en grammes ou onces directement, sinon en kg ou lb) et se trie selon la quantité calculée. Les séries non pérennes affichent toute la plantation même sans dates de récolte ; les cultures pérennes affichent la projection de la saison active. Les modifications de surface, mètres de planche, nombre de plants, culture ou type de planification mettent à jour la valeur dès l’enregistrement. Si des données manquent (rendement prévu, unité de rendement, surface ou nombre de plants), aucune quantité n’est affichée et l’infobulle (accessible au clavier) en indique la raison. Le même montant apparaît dans les **détails de la série** sur ordinateur et téléphone.

## Dates prévues et réelles

Le tableau propose trois affichages des dates :

- **Prévues** : consulter et modifier les dates prévues. C’est l’affichage par défaut.
- **Réelles** : dates réelles ; les valeurs manquantes restent vides.
- **Réelles ou prévues** : la date réelle ou, à défaut, la date prévue ; pour les récoltes, la récolte estimée d’après les dates réelles.

Dans **Réelles** et **Réelles ou prévues**, vous modifiez les dates réelles. Le tableau mémorise le dernier affichage dans ce navigateur. Sur téléphone, saisissez les dates réelles dans la série ouverte. Dans **Prévues**, les cellules de date des lignes d’historique importées restent vides mais marquées : elles n’ont que des dates réelles, visibles dans **Réelles** et **Réelles ou prévues**.

Si une culture est déjà en place, ajoutez une ligne dans **Réelles** ou **Réelles ou prévues** et saisissez la date réelle de semis ou de plantation. La ligne est enregistrée sans date prévue ; saisissez ensuite les autres dates réelles. Si la date se situe dans une autre saison, vous choisissez la saison. Les dates réelles déplacent le calendrier, l’occupation et la prévision de rendement ; les dates prévues restent inchangées. Si elles révèlent un conflit avec d’autres séries, la ligne est tout de même enregistrée et un avertissement s’affiche. Une pépinière seule n’occupe encore aucune surface. Si vous saisissez dans **Prévues** une date prévue antérieure à la saison et qui n’est pas dans le futur, le message d’erreur demande si la culture est déjà en place. **Enregistrer comme date réelle** transforme la date en date réelle et supprime la date prévue ; la ligne reste en cours de modification et n’est enregistrée qu’ensuite. Pour un plan de culture déjà enregistré, c’est une seule étape que vous pouvez annuler. Sur téléphone, le formulaire propose le même bouton.

Une date réelle ne peut pas être dans le futur. Si vous en saisissez une, rien n’est enregistré. Pour le début des semis en pépinière, le semis et la plantation, le message d’erreur propose **Enregistrer comme date prévue** : la date devient la date prévue et le tableau passe à **Prévues**, pour que les lignes suivantes soient elles aussi planifiées ; l’enregistrement reste à votre main. Les dates de récolte n’ont pas ce bouton, car la récolte prévue suit la date de plantation. Les détails du plan de culture et l’importation refusent aussi les dates réelles futures.

Cela vaut aussi pour les cultures plantées avant votre première saison, par exemple une haie de mûres de 2006 : saisissez la vraie date réelle. La série appartient à la première saison, garde sa date et n’a besoin d’aucune saison antérieure ; si vous l’ajoutez dans une saison ultérieure, la première saison vous est proposée. Le calendrier et le Graphique l’affichent à partir du début de la saison choisie, et elle ne crée ni tâches ni besoin en semences ou plants. Pour les cultures vivaces, la date de fin de culture est proposée à partir de la date réelle de plantation et de la **Durée productive**, et l’âge de production compte depuis la plantation. Si cette date précède déjà la saison, une icône d’avertissement apparaît à côté de la culture et la série n’occupe pas encore la surface. Si la culture est toujours en place, ouvrez **Détails de la série** et saisissez la date prévue avec **Modifier la date de fin de culture**. Dans les saisons suivantes, elle se poursuit ensuite comme les autres cultures vivaces.

## Rotation des cultures et planches adaptées

L’affectation d’une planche vérifie la rotation des cultures. Si la même famille botanique revient trop tôt sur la planche, un avertissement s’affiche. **Afficher les planches adaptées** liste les planches libres sur la période et compatibles avec la rotation. Les cultures de la même famille présentes en même temps sur la planche ne déclenchent pas d’avertissement entre elles. Si l’une suit l’autre seulement pendant sa phase de récolte, la vérification a toujours lieu. Une culture permanente est également contrôlée, une seule fois, à sa plantation. Une culture ultérieure de la même famille compte son délai de retour à partir de l’année de la date de fin de culture de la culture permanente.

## Calendrier de culture

**Planification des cultures → Calendrier** affiche vos séries sur une frise chronologique. Il vous aide à repérer l’occupation, les phases de pépinière, les périodes de récolte et les chevauchements.

- Basculez entre la vue occupation et la vue pépinière.
- La vue pépinière montre les plantations de plants autoproduits ; les semis directs et les plants achetés n’ont pas de phase en pépinière. Si une série n’a pas de date de plantation prévue ou de durée en pépinière, une ligne au-dessus du calendrier indique le nombre et la raison, par exemple « 3 séries ne sont pas affichées : 2 sans date de plantation prévue, 1 sans durée en pépinière ». Cliquez sur une raison pour accéder à la série ou à la culture ; s’il y en a plusieurs, choisissez d’abord dans la liste. Une date réelle seule ne suffit pas.
- Survolez une entrée pour voir ses détails.
- **Déplacer la période** fait glisser une série vers la gauche ou la droite. Toutes les phases se déplacent ensemble.
- Si la surface libre de la planche ne suffit pas pour la nouvelle période, le calendrier entoure la barre en rouge et indique la surface manquante. Une fois la barre relâchée, **Utiliser la surface restante** enregistre ensemble la nouvelle période et la surface réduite ; **Annuler** laisse la série inchangée. Si aucune surface n’est libre, si la surface découle de rangs, du Graphique ou de plantes individuelles, ou si des dates, des récoltes ou des pertes sont déjà enregistrées, vous pouvez seulement annuler.
- Si une barre commence par une date réelle, une ligne pointillée indique un début prévu différent. Si le début réel est plus tardif, un contour en pointillés va du début prévu à la barre. L’infobulle de la barre indique l’écart en jours. Une telle barre ne se déplace pas dans le calendrier : modifiez la date réelle dans le tableau.

## Notes et photos

L’icône de notes d’une ligne conserve observations, photos et pièces jointes directement sur la série.

## Enregistrer directement récoltes et pertes

Depuis le menu d’actions d’une ligne enregistrée (clic droit ou menu à trois points) et le menu des cartes sur mobile, **Enregistrer une récolte** et **Enregistrer une perte** ouvrent directement la boîte de saisie sans passer par les détails de la série. La culture, l’affectation et la date adaptée à la saison sont préremplies ; les saisies existantes restent modifiables dans les détails ou sous **Récoltes**.
